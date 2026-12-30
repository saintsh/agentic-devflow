import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { findMatches, type FindItem } from "../lib/finder";
import { Icon } from "./Icon";

type Props<T> = {
  index: () => FindItem<T>[];
  go: (target: T) => void;
  placeholder: string;
};

function onMac() {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
}

export function QuickFind<T>(props: Props<T>) {
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.altKey ||
        e.shiftKey ||
        (!e.metaKey && !e.ctrlKey) ||
        e.key.toLowerCase() !== "k" ||
        document.querySelector("dialog[open]")
      )
        return;
      if (
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest("input,textarea,select"))
      )
        return;
      e.preventDefault();
      setOpen(true);
    };
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, []);
  return (
    <>
      <button
        type="button"
        className="find-trigger"
        aria-label="快速查找"
        aria-haspopup="dialog"
        aria-keyshortcuts="Meta+K Control+K"
        onClick={() => setOpen(true)}
      >
        <Icon name="search" size={16} />
        <span>搜索或跳转…</span>
        <kbd>{onMac() ? "⌘ K" : "Ctrl K"}</kbd>
      </button>
      {open && (
        <SearchDialog
          items={props.index()}
          recent={recent}
          placeholder={props.placeholder}
          close={() => setOpen(false)}
          pick={(item) => {
            setRecent((ids) => [item.id, ...ids.filter((id) => id !== item.id)].slice(0, 4));
            setOpen(false);
            props.go(item.target);
          }}
        />
      )}
    </>
  );
}

function SearchDialog<T>({
  items,
  recent,
  close,
  pick,
  placeholder,
}: {
  items: FindItem<T>[];
  recent: string[];
  close: () => void;
  pick: (item: FindItem<T>) => void;
  placeholder: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const activeRow = useRef<HTMLDivElement>(null);
  const id = useId();
  const [q, setQ] = useState("");
  const [scope, setScope] = useState("");
  const [cursor, setCursor] = useState<string>();
  const [limit, setLimit] = useState(40);
  const groups = [...new Set(items.map((i) => i.group))];
  const matches = findMatches(items, q, scope, recent);
  const rows = matches.slice(0, limit);
  const index = cursor
    ? Math.max(
        0,
        rows.findIndex((item) => item.id === cursor),
      )
    : 0;
  const active = rows[index];
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    input.current?.focus();
    return () => modal.close();
  }, []);
  useLayoutEffect(() => {
    activeRow.current?.scrollIntoView({ block: "nearest" });
  }, [index, q, scope]);
  const change = (query: string, group: string) => {
    setQ(query);
    setScope(group);
    setCursor(undefined);
    setLimit(40);
    input.current?.focus();
  };
  const choose = (item: FindItem<T>) => {
    dialog.current?.close();
    pick(item);
  };
  return (
    <dialog
      ref={dialog}
      className="find-dialog"
      aria-label="快速查找"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="find-inner">
        <div className="find-input">
          <Icon name="search" size={20} />
          <input
            ref={input}
            role="combobox"
            aria-controls={id}
            aria-label="快速查找内容"
            aria-expanded="true"
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            aria-activedescendant={active ? id + "-" + index : undefined}
            value={q}
            placeholder={placeholder}
            maxLength={120}
            onChange={(e) => change(e.target.value, scope)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter" && active && !e.repeat) {
                e.preventDefault();
                choose(active);
              }
              if ((e.key === "ArrowDown" || e.key === "ArrowUp") && matches.length) {
                e.preventDefault();
                const next =
                  e.key === "ArrowDown"
                    ? (index + 1) % matches.length
                    : index <= 0
                      ? matches.length - 1
                      : index - 1;
                if (next >= limit) setLimit(next + 40);
                setCursor(matches[next].id);
              }
            }}
          />
          <button type="button" className="find-dismiss" onClick={close} aria-label="关闭快速查找">
            <Icon name="close" size={18} />
          </button>
        </div>
        <div className="find-scopes" role="group" aria-label="查找范围">
          {["", ...groups, ...(scope && !groups.includes(scope) ? [scope] : [])].map((group) => (
            <button key={group} type="button" aria-pressed={group === scope} onClick={() => change(q, group)}>
              {group || "全部"}
            </button>
          ))}
        </div>
        <div className="find-results" id={id} role="listbox" aria-label="查找结果">
          {rows.map((item, i) => (
            <div
              key={item.id}
              role="option"
              id={id + "-" + i}
              ref={i === index ? activeRow : undefined}
              aria-selected={i === index}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(item)}
              className="find-row"
            >
              <span className="find-icon">
                <Icon name={item.icon} size={17} />
              </span>
              <span>
                <strong>{item.title}</strong>
                <small>{item.detail}</small>
              </span>
              <span className="find-kind">
                {!q && recent.includes(item.id) && <Icon name="clock" size={13} />}
                {item.group}
              </span>
            </div>
          ))}
        </div>
        {!matches.length && (
          <div className="find-empty">
            <Icon name="search" size={25} />
            <b>没有匹配的结果</b>
            <button type="button" onClick={() => change("", "")}>
              清除搜索和筛选
            </button>
          </div>
        )}
        {matches.length > limit && (
          <button className="find-more" type="button" onClick={() => setLimit((n) => n + 40)}>
            显示更多结果
          </button>
        )}
        <footer>
          <span role="status">{matches.length} 项 · 当前工作区</span>
          <span>↑ ↓ 选择　↵ 打开　Esc 关闭</span>
        </footer>
      </div>
    </dialog>
  );
}
