use std::path::{Path, PathBuf};

use rusqlite::params;
use tauri::{AppHandle, Manager, Runtime, State};

use crate::commands::{projects, tasks};
use crate::db::{now, Db};
use crate::error::{Error, Result};
use crate::git;
use crate::models::Task;

/// Worktrees live under the app's data dir, keyed by project, so a repo never
/// gains untracked directories and everything is removable in one place.
fn worktree_root<R: Runtime>(app: &AppHandle<R>, project_id: &str) -> Result<PathBuf> {
    Ok(app.path().app_data_dir()?.join("worktrees").join(project_id))
}

/// Gives a card its own checkout, or returns the one it already has. Returns
/// `None` only when the project is not a git repository — that is the
/// "skippable for non-git tasks" path, not an error. A card that wants no
/// worktree still comes back, on its branch in the project directory.
pub fn ensure<R: Runtime>(app: &AppHandle<R>, db: &Db, task_id: &str) -> Result<Option<Task>> {
    let (task, project) = db.with(|conn| {
        let task = tasks::get(conn, task_id)?;
        let project = projects::get(conn, &task.project_id)?;
        Ok((task, project))
    })?;

    if task.worktree_path.is_some() {
        return Ok(Some(task));
    }
    let repo = Path::new(&project.path);
    if !git::is_repo(repo) {
        return Ok(None);
    }

    // A card that asks for neither a branch nor a checkout runs on whatever the
    // project has checked out: inventing a branch for it is a side effect nobody
    // chose. Only a worktree needs a branch of its own, since git will not check
    // one branch out twice. Its branch stays unset, so a later run does not
    // switch back to wherever the project happened to be the first time.
    let wants_worktree = task.use_worktree && project.use_worktrees;
    if task.branch.is_none() && !wants_worktree {
        return Ok(Some(task));
    }

    // A branch the card names is checked out as given; one we invent has to be
    // free, or the card silently joins whatever is already on that name.
    let branch = task
        .branch
        .clone()
        .unwrap_or_else(|| git::unused_branch(repo, &task.title));
    // A pull-request card names a branch that may only exist on the remote.
    if !git::branch_exists(repo, &branch) {
        git::fetch_branch(repo, &branch);
    }

    // A branch already checked out somewhere is joined there — git will not check
    // one branch out twice, and a card added from a worktree in the sidebar is
    // meant to run in that worktree.
    if let Some(existing) = git::worktrees(repo)?
        .into_iter()
        .find(|worktree| worktree.branch.as_deref() == Some(branch.as_str()))
    {
        let path = (!existing.main).then_some(existing.path);
        db.with(|conn| {
            conn.execute(
                "UPDATE tasks SET branch = ?2, worktree_path = ?3, updated_at = ?4 WHERE id = ?1",
                params![task.id, branch, path, now()],
            )?;
            Ok(())
        })?;
        return db.with(|conn| tasks::get(conn, task_id)).map(Some);
    }

    // The card has the final say: a project can hand every card its own checkout
    // and still have one card that runs in the project directory. That card
    // still gets its branch — an agent left on whatever happened to be checked
    // out is how work lands on the wrong one.
    if !wants_worktree {
        git::checkout(repo, &branch)?;
        db.with(|conn| {
            conn.execute(
                "UPDATE tasks SET branch = ?2, updated_at = ?3 WHERE id = ?1",
                params![task.id, branch, now()],
            )?;
            Ok(())
        })?;
        // No worktree path, which the runner reads as the project directory.
        return db.with(|conn| tasks::get(conn, task_id)).map(Some);
    }

    let path = worktree_root(app, &project.id)?.join(branch.replace('/', "-"));
    let created = git::add_worktree(repo, &path, &branch)?;
    // A worktree is a new directory the agent has never seen, so it gets asked
    // about separately from the project it came from.
    if let Err(error) = crate::trust::trust(&created) {
        log::warn!("could not record workspace trust for the worktree: {error}");
    }

    db.with(|conn| {
        conn.execute(
            "UPDATE tasks SET branch = ?2, worktree_path = ?3, updated_at = ?4 WHERE id = ?1",
            params![task.id, branch, created.to_string_lossy(), now()],
        )?;
        Ok(())
    })?;

    db.with(|conn| tasks::get(conn, task_id)).map(Some)
}

/// The branches a card can be pointed at. Empty when the project is not a repo,
/// which is also how the composer knows not to offer the choice.
#[tauri::command(async)]
pub fn list_branches(db: State<Db>, project_id: String) -> Result<Vec<String>> {
    let project = db.with(|conn| projects::get(conn, &project_id))?;
    let repo = Path::new(&project.path);
    if !git::is_repo(repo) {
        return Ok(Vec::new());
    }
    git::branches(repo)
}

#[tauri::command(async)]
pub fn ensure_worktree(app: AppHandle, db: State<Db>, task_id: String) -> Result<Option<Task>> {
    ensure(&app, &db, &task_id)
}

#[tauri::command(async)]
pub fn remove_worktree(db: State<Db>, task_id: String) -> Result<Task> {
    let (task, project) = db.with(|conn| {
        let task = tasks::get(conn, &task_id)?;
        let project = projects::get(conn, &task.project_id)?;
        Ok((task, project))
    })?;

    let path = task
        .worktree_path
        .clone()
        .ok_or_else(|| Error::Invalid("this card has no worktree".into()))?;
    git::remove_worktree(Path::new(&project.path), Path::new(&path))?;

    db.with(|conn| {
        conn.execute(
            "UPDATE tasks SET worktree_path = NULL, updated_at = ?2 WHERE id = ?1",
            params![task.id, now()],
        )?;
        tasks::get(conn, &task_id)
    })
}

/// Every checkout of the project's repository, the project's own first. Empty
/// when the project is not a repo.
#[tauri::command(async)]
pub fn list_worktrees(db: State<Db>, project_id: String) -> Result<Vec<git::Worktree>> {
    let project = db.with(|conn| projects::get(conn, &project_id))?;
    let repo = Path::new(&project.path);
    if !git::is_repo(repo) {
        return Ok(Vec::new());
    }
    git::worktrees(repo)
}

/// Removes a checkout by path — including ones no card made — and lets any card
/// that was running in it fall back to the project directory.
#[tauri::command(async)]
pub fn remove_project_worktree(db: State<Db>, project_id: String, path: String) -> Result<()> {
    let project = db.with(|conn| projects::get(conn, &project_id))?;
    let repo = Path::new(&project.path);
    let listed = git::worktrees(repo)?;
    let target = listed
        .iter()
        .find(|worktree| worktree.path == path)
        .ok_or_else(|| Error::Invalid("not a worktree of this project".into()))?;
    if target.main {
        return Err(Error::Invalid("the project's own checkout cannot be removed".into()));
    }
    git::remove_worktree(repo, Path::new(&path))?;

    db.with(|conn| {
        conn.execute(
            "UPDATE tasks SET worktree_path = NULL, updated_at = ?3
             WHERE project_id = ?1 AND worktree_path = ?2",
            params![project.id, path, now()],
        )?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(repo: &Path, args: &[&str]) -> String {
        let output = crate::platform::command("git").args(args).current_dir(repo).output().unwrap();
        assert!(output.status.success(), "git {args:?} failed");
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    fn card(db: &Db, repo: &Path, id: &str, branch: Option<&str>) {
        db.with(|conn| {
            conn.execute("INSERT OR IGNORE INTO organizations (id, name) VALUES ('o', 'o')", [])?;
            conn.execute(
                "INSERT OR IGNORE INTO projects (id, org_id, name, path, is_git, use_worktrees,
                                                 created_at, updated_at)
                 VALUES ('p', 'o', 'p', ?1, 1, 1, ?2, ?2)",
                params![repo.to_string_lossy(), now()],
            )?;
            conn.execute(
                "INSERT OR IGNORE INTO board_groups (id, project_id, name, board_type)
                 VALUES ('g', 'p', 'Todo', 'todo')",
                [],
            )?;
            conn.execute(
                "INSERT INTO tasks (id, project_id, group_id, title, branch, use_worktree,
                                    created_at, updated_at)
                 VALUES (?1, 'p', 'g', 'Fix the thing', ?2, 0, ?3, ?3)",
                params![id, branch, now()],
            )?;
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn a_card_that_asks_for_no_branch_stays_on_the_current_one() {
        let root = std::env::temp_dir().join(format!("agent-board-stay-{}", std::process::id()));
        let repo = root.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        for args in [
            vec!["init", "--initial-branch=main"],
            vec!["config", "user.email", "test@example.com"],
            vec!["config", "user.name", "Test"],
            vec!["commit", "--allow-empty", "-m", "root"],
            vec!["checkout", "-b", "feature"],
        ] {
            git(&repo, &args);
        }

        let app = tauri::test::mock_app();
        let db = Db::open_in_memory().unwrap();
        card(&db, &repo, "stay", None);
        card(&db, &repo, "named", Some("main"));

        let task = ensure(app.handle(), &db, "stay").unwrap().unwrap();
        assert_eq!(task.branch, None, "no branch is recorded, so a rerun never switches");
        assert_eq!(task.worktree_path, None);
        assert_eq!(git(&repo, &["rev-parse", "--abbrev-ref", "HEAD"]), "feature");
        assert_eq!(git(&repo, &["branch", "--format=%(refname:short)"]), "feature\nmain");

        // Naming a branch is still how a card asks to switch.
        let task = ensure(app.handle(), &db, "named").unwrap().unwrap();
        assert_eq!(task.branch.as_deref(), Some("main"));
        assert_eq!(git(&repo, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");

        std::fs::remove_dir_all(&root).ok();
    }
}
