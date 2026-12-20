export type ToolCategory =
  | "run"
  | "read"
  | "search"
  | "write"
  | "edit"
  | "web"
  | "image"
  | "agent"
  | "budget"
  | "danger"
  | "other";

export interface ToolVisual {
  category: ToolCategory;
  icon: string;
}

/**
 * Google Material Symbols + dedicated category colors per tool.
 * Names are matched narrowly first so e.g. context_compress is not mistaken for
 * a shell command, and wildcard patterns are ordered from specific to generic.
 */
export function toolVisual(toolName: string): ToolVisual {
  const n = toolName.toLowerCase();
  if (n === "bash" || n === "shell" || n === "cmd" || n === "powershell" || n === "run" || n === "exec" || n === "execute") {
    return { category: "run", icon: "terminal_2" };
  }
  if (n.includes("context_compress") || n.includes("compress") || n.includes("compact")) {
    return { category: "other", icon: "unfold_less" };
  }
  if (n.includes("context_budget") || n.includes("budget")) {
    return { category: "budget", icon: "speed" };
  }
  if (n.includes("delete") || n.includes("remove")) return { category: "danger", icon: "delete" };
  if (n.includes("ask_question") || n.includes("question")) return { category: "agent", icon: "help" };
  if (n.includes("skill") || n.includes("extension")) return { category: "agent", icon: "extension" };
  if (n === "todo" || n === "todolist" || n === "task" || n.includes("plan")) {
    return { category: "agent", icon: "checklist" };
  }
  if (n.includes("subagent") || n === "agent" || n.includes("agent")) return { category: "agent", icon: "hub" };
  if (n.includes("image") || n.includes("vision") || n.includes("screenshot") || n.includes("capture")) {
    return { category: "image", icon: "image" };
  }
  if (
    n === "fetch" ||
    n === "fetch_content" ||
    n === "web_search" ||
    n === "url" ||
    n === "http" ||
    n.includes("fetch") ||
    n.includes("browser") ||
    n.includes("navigate") ||
    n.includes("web") ||
    n.includes("http")
  ) {
    return { category: "web", icon: "public" };
  }
  if (n === "write" || n === "create" || n.includes("write") || n.includes("create") || n.includes("save_file")) {
    return { category: "write", icon: "edit_line" };
  }
  if (n === "edit" || n === "multi_edit" || n.includes("edit") || n.includes("patch") || n.includes("replace")) {
    return { category: "edit", icon: "edit" };
  }
  if (n === "grep" || n === "search" || n.includes("grep") || n.includes("search")) {
    return { category: "search", icon: "search" };
  }
  if (n === "glob" || n === "find" || n === "ls" || n === "list" || n.includes("glob") || n.includes("list_dir")) {
    return { category: "read", icon: "folder_open" };
  }
  if (n === "read" || n === "view" || n === "cat" || n.includes("read")) {
    return { category: "read", icon: "folder_eye" };
  }
  return { category: "other", icon: "build" };
}
