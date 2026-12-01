pub mod agents;
pub mod browser;
pub mod editor;
pub mod groups;
pub mod index;
pub mod mcp;
pub mod notify;
pub mod orgs;
pub mod planner;
pub mod plugins;
pub mod projects;
pub mod runs;
pub mod settings;
pub mod slash;
pub mod system_terminal;
pub mod tasks;
pub mod terminal;
pub mod tmp;
pub mod worktrees;

#[cfg(test)]
mod tests;

#[cfg(test)]
mod main_thread {
    /// A synchronous Tauri command runs on the main thread, and one slow git,
    /// screenshot or network call there froze the whole window. Every command
    /// must be `async` or `#[tauri::command(async)]`.
    #[test]
    fn no_command_runs_on_the_main_thread() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut offenders = Vec::new();
        let mut stack = vec![dir];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                if path.extension().is_none_or(|ext| ext != "rs") {
                    continue;
                }
                let text = std::fs::read_to_string(&path).unwrap();
                let lines: Vec<&str> = text.lines().collect();
                for (index, line) in lines.iter().enumerate() {
                    if line.trim() != "#[tauri::command]" {
                        continue;
                    }
                    let signature = lines[index + 1..].iter().find(|l| l.contains("fn "));
                    if signature.is_some_and(|l| !l.contains("async fn")) {
                        offenders.push(format!("{}:{}", path.display(), index + 1));
                    }
                }
            }
        }
        assert!(offenders.is_empty(), "synchronous commands: {offenders:?}");
    }
}
