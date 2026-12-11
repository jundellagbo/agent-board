"use client";

import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useSyncExternalStore } from "react";

import {
  CircleStopIcon,
  FolderOpenIcon,
  GitBranchIcon,
  PaperclipIcon,
  PencilIcon,
  PlayIcon,
  RadioTowerIcon,
  TrashIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { AttachmentStrip } from "./Attachments";
import { StatusBadge } from "./StatusBadge";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "./ui/context-menu";
import { Badge } from "./ui/badge";
import * as terminals from "@/lib/terminals";
import type { RunState, Task, TmpFile } from "@/lib/types";

const noSession = () => undefined;

export type CardAction =
  "interrupt" | "continue" | "block" | "drop" | "remote" | "remove" | "edit" | "open" | "files";

const LIVE: RunState[] = ["queued", "planning", "running", "needs_approval"];

const ACTIONS: { id: CardAction; label: string; icon: typeof PlayIcon; danger?: boolean }[] = [
  { id: "interrupt", label: "Interrupt — stop what it is doing", icon: CircleStopIcon },
  { id: "continue", label: "Continue — tell it to carry on", icon: PlayIcon },
  { id: "block", label: "Block — hand it back to a person", icon: TriangleAlertIcon },
  { id: "drop", label: "Drop — abandon this run", icon: TrashIcon, danger: true },
];

function Controls({
  task,
  fileCount,
  onAction,
}: {
  task: Task;
  fileCount: number;
  onAction: (action: CardAction) => void;
}) {
  const live = LIVE.includes(task.runState);

  return (
    <div className="mt-1.5 flex items-center gap-0.5">
      <button
        type="button"
        title={
          task.remote
            ? "Remote control on — the agent can be driven from a phone"
            : "Remote control off"
        }
        aria-label="Remote control"
        aria-pressed={task.remote}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onAction("remote");
        }}
        className={`rounded p-1 transition-colors hover:bg-muted ${
          task.remote ? "text-primary" : "text-muted-foreground/50"
        }`}
      >
        <RadioTowerIcon className="size-3.5" />
      </button>

      {fileCount > 0 && (
        <button
          type="button"
          title="Show all of this card's files"
          aria-label={`Show all files (${fileCount})`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onAction("files");
          }}
          className="flex items-center gap-0.5 rounded p-1 text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground"
        >
          <PaperclipIcon className="size-3.5" />
          <span className="font-mono text-[0.6875rem] tabular-nums">{fileCount}</span>
        </button>
      )}

      {live &&
        ACTIONS.map(({ id, label, icon: Icon, danger }) => (
          <button
            key={id}
            type="button"
            title={label}
            aria-label={label}
            // The card is draggable and opens on click; these must do neither.
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onAction(id);
            }}
            className={`rounded p-1 text-muted-foreground transition-colors hover:bg-muted ${
              danger ? "hover:text-destructive" : "hover:text-foreground"
            }`}
          >
            <Icon className="size-3.5" />
          </button>
        ))}
    </div>
  );
}

/** Placeholder lines while a live card has nothing on screen yet, so a running
 *  card never looks idle. */
const STARTING: Partial<Record<RunState, string>> = {
  queued: "Preparing the agent…",
  planning: "Planning…",
};

/**
 * The card's mini-terminal: the agent's last few lines plus its own status
 * line, e.g. "Jitterbugging… (12s)". Always drawn while a run is live, so the
 * card says what is happening without a trip to its terminal. The status row
 * has a fixed height and truncates, so a status changing every second never
 * moves the cards underneath.
 */
function MiniTerminal({ task }: { task: Task }) {
  // Subscribed here rather than passed down: an agent's status changes every
  // second, and threading it through the board re-rendered every column and
  // card on each tick, which froze the window with several agents running.
  const status = useSyncExternalStore(
    terminals.subscribe,
    () => terminals.statusOf(task.id),
    noSession,
  );
  const lines = useSyncExternalStore(
    terminals.subscribe,
    () => terminals.recentOf(task.id),
    noSession,
  );
  const live = LIVE.includes(task.runState);
  const shown = lines && lines.length > 0 ? lines : null;
  if (!live && !shown) return null;

  const waiting = task.runState === "needs_approval";
  const label = waiting ? "Waiting for you" : (status ?? "Working…");
  return (
    <div
      aria-label="Agent terminal"
      className="mt-1.5 overflow-hidden rounded-md border border-border bg-background font-mono text-[0.6875rem] leading-snug"
    >
      {live && (
        <div className="h-0.5 overflow-hidden bg-muted">
          <span
            className={`activity-bar block h-full w-1/3 ${waiting ? "bg-warning" : "bg-primary"}`}
          />
        </div>
      )}
      <pre className="px-2 py-1 text-muted-foreground">
        {shown ? (
          shown.map((line, index) => (
            <span key={index} className="block truncate">
              {line}
            </span>
          ))
        ) : (
          <span className="block truncate italic">
            {STARTING[task.runState] ?? "Waiting for output…"}
          </span>
        )}
      </pre>
      {live && (
        <Tooltip>
          <TooltipTrigger
            render={
              <p
                className={`h-5 truncate border-t border-border px-2 leading-5 ${
                  waiting ? "text-warning" : "text-primary"
                }`}
              >
                {label}
              </p>
            }
          />
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

export function TaskCardBody({
  task,
  dragging,
  onAction,
  files = [],
  onOpenFile,
  onRemoveFile,
}: {
  task: Task;
  dragging?: boolean;
  onAction?: (action: CardAction) => void;
  /** What this card was given and what its agent handed back. */
  files?: TmpFile[];
  onOpenFile?: (file: TmpFile) => void;
  onRemoveFile?: (file: TmpFile) => void;
}) {
  return (
    <article
      className={`relative rounded-lg border border-border bg-card px-2.5 py-2 text-left shadow-sm ${
        dragging ? "shadow-lg ring-1 ring-ring" : ""
      }`}
    >
      {/* Out of the flow, so a card does not grow a row the moment its agent
          starts. The title keeps the corner clear whatever state it is in — a
          reserved gap costs nothing next to the whole card jumping. */}
      <div className="absolute top-2 right-2">
        <StatusBadge state={task.runState} />
      </div>

      {/* A card's own text is the one thing on the board nobody has vetted: the
          attachment picker writes file paths straight into it, and a path is a
          single unbreakable word wider than any column. */}
      <p className="line-clamp-3 pr-24 text-[0.9375rem] leading-snug wrap-anywhere">{task.title}</p>
      {task.body && (
        <p className="mt-1 line-clamp-2 text-xs text-muted-foreground wrap-anywhere">{task.body}</p>
      )}
      <MiniTerminal task={task} />
      {onOpenFile && <AttachmentStrip files={files} onOpen={onOpenFile} onRemove={onRemoveFile} />}
      {onAction && <Controls task={task} fileCount={files.length} onAction={onAction} />}
      {task.githubNumber !== null && (
        <p className="mt-1 font-mono text-xs text-muted-foreground">
          {task.githubKind === "pull" ? "PR" : "issue"} #{task.githubNumber}
        </p>
      )}
      {task.branch && (
        // Long branch names are the norm, so the badge truncates and keeps the
        // whole name in its tooltip rather than widening the card.
        <Badge
          variant="outline"
          title={task.branch}
          className="mt-1.5 max-w-full font-mono font-normal text-muted-foreground"
        >
          <GitBranchIcon />
          {/* Without min-w-0 a flex child will not shrink below its text, so the
              badge would grow instead of the name ellipsing. */}
          <span className="min-w-0 truncate">{task.branch}</span>
        </Badge>
      )}
    </article>
  );
}

export function TaskCard({
  task,
  onOpen,
  onAction,
  files,
  onOpenFile,
  onRemoveFile,
  editor,
}: {
  task: Task;
  onOpen: (task: Task) => void;
  onAction: (task: Task, action: CardAction) => void;
  files?: TmpFile[];
  onOpenFile: (file: TmpFile) => void;
  onRemoveFile: (file: TmpFile) => void;
  /** Name of the editor a card can be opened in, when there is one. */
  editor?: string;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    data: { groupId: task.groupId },
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? "opacity-40" : undefined}
    >
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <div
              {...attributes}
              {...listeners}
              role="button"
              tabIndex={0}
              onClick={() => onOpen(task)}
              onKeyDown={(event) => {
                if (event.key === "Enter") onOpen(task);
              }}
              className="cursor-grab active:cursor-grabbing"
            >
              <TaskCardBody
                task={task}
                onAction={(action) => onAction(task, action)}
                files={files}
                onOpenFile={onOpenFile}
                onRemoveFile={onRemoveFile}
              />
            </div>
          }
        />
        <ContextMenuContent>
          <ContextMenuItem onClick={() => onAction(task, "edit")}>
            <PencilIcon />
            Edit card…
          </ContextMenuItem>
          <ContextMenuItem disabled={!editor} onClick={() => onAction(task, "open")}>
            <FolderOpenIcon />
            {editor ? `Open in ${editor}` : "No editor found"}
          </ContextMenuItem>
          {/* Only when there is something to open: the store is per card, and an
              empty one has no directory on disk yet. */}
          {files && files.length > 0 && (
            <ContextMenuItem onClick={() => onAction(task, "files")}>
              <PaperclipIcon />
              Show all files
            </ContextMenuItem>
          )}
          <ContextMenuItem variant="destructive" onClick={() => onAction(task, "remove")}>
            <TrashIcon />
            Remove card…
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </li>
  );
}
