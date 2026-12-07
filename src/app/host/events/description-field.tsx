"use client";

import { useEffect, useRef, useState } from "react";
import { Bold, Italic, Heading, List, ListOrdered, Link2 } from "lucide-react";
import { RICH_TEXT_CLASS } from "@/components/rich-text-style";
import type { DescriptionFormat } from "@/domain/rich-text";
import { cn } from "@/lib/utils";

/**
 * The host's description box: a textarea that works, with an editor on top of
 * it when there is JavaScript to run one.
 *
 * ## Why it is built this way round
 *
 * A WYSIWYG editor is a client component by nature — there is no server-only
 * way to toggle bold on a selection. Every other form in this app submits with
 * scripting off, and this one must too, so the thing that *submits* is never
 * the editor:
 *
 *   - A real `<textarea name="description">` is in the server's own markup and
 *     is always the field the browser posts. With no JavaScript the host types
 *     prose into it and gets a plain description, exactly as before.
 *   - Once this component mounts, the textarea is hidden (`hidden`, not
 *     removed and not disabled — a hidden control still submits) and a
 *     `contenteditable` region is shown in its place. Everything typed there
 *     is copied into the textarea on every keystroke, so the thing that posts
 *     is still the textarea.
 *   - A hidden `descriptionFormat` input says which of the two the host used.
 *     A form that lost it, or that never had JavaScript, is plain text — the
 *     safe half, since plain text is escaped on display.
 *
 * ## What it does not do
 *
 * It does not sanitise. The browser's own `execCommand` emits whatever that
 * browser emits — a `<div>` here, a `<span style>` there — and trying to
 * second-guess the allow-list on the client would mean two allow-lists that
 * can disagree, which is worse than one. The server is the only authority:
 * it sanitises before storage, so after a save the host is looking at exactly
 * what the guest will read. See `domain/rich-text`.
 *
 * `document.execCommand` is deprecated and has no replacement; it is also the
 * only thing every browser implements for this, and it keeps the component to
 * no dependencies. The cost of it misbehaving is formatting, not safety.
 *
 * ## Headings
 *
 * One heading button, not six. The invitation page owns its `<h1>` and the
 * allow-list flattens every heading to `<h2>` to keep that outline correct
 * (KAN-22), so offering the host a choice of level would be offering them a
 * choice that is thrown away.
 */

/** A toolbar button and the `execCommand` behind it. */
interface Tool {
  label: string;
  icon: typeof Bold;
  command: string;
  /** The argument the command takes, for the ones that take one. */
  value?: string;
}

const TOOLS: readonly Tool[] = [
  { label: "Bold", icon: Bold, command: "bold" },
  { label: "Italic", icon: Italic, command: "italic" },
  { label: "Heading", icon: Heading, command: "formatBlock", value: "h2" },
  { label: "Bulleted list", icon: List, command: "insertUnorderedList" },
  { label: "Numbered list", icon: ListOrdered, command: "insertOrderedList" },
  { label: "Link", icon: Link2, command: "createLink" },
];

/** Escapes text so it can be put into the editor as the words it is. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * A plain description as paragraphs, for a host who wrote one before this
 * ticket and has now opened the form with JavaScript running. Their blank
 * lines become paragraphs and their single newlines become breaks, which is
 * what `whitespace-pre-wrap` was showing the guest anyway.
 */
function paragraphsFrom(text: string): string {
  const blocks = text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block !== "");
  if (blocks.length === 0) return "";
  return blocks
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, "<br />")}</p>`)
    .join("");
}

const BUTTON = cn(
  "inline-flex size-9 items-center justify-center rounded-md border border-input",
  "bg-card text-muted-foreground transition-colors",
  "hover:bg-muted hover:text-foreground",
  "focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring outline-none",
);

const BOX = cn(
  "min-h-32 w-full rounded-md border border-input bg-card px-3 py-2",
  "text-base text-muted-foreground shadow-xs transition-colors",
  "focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring outline-none",
);

export function DescriptionField({
  /** The markup or prose already stored, with no marker in it. */
  defaultBody,
  /** Which of the two the stored value is. */
  defaultFormat,
  /**
   * The id of the element holding this field's refusal, when it was refused.
   * Absent means it was not. One prop rather than an `invalid` boolean beside
   * it, because they could not disagree: the refusal's id *is* the fact of the
   * refusal. See `fieldAria` in `./fields`, which does the same job for the
   * controls this form builds out of `Field` and `SelectField`.
   */
  errorMessageId,
}: {
  defaultBody: string;
  defaultFormat: DescriptionFormat;
  errorMessageId?: string;
}) {
  /**
   * False on the server and on the first client render, so the markup the
   * browser gets and the markup React expects are the same one. The effect
   * below is what turns the editor on, which means it is only ever on when
   * there is JavaScript to run it.
   */
  const [enhanced, setEnhanced] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<HTMLDivElement>(null);

  useEffect(() => setEnhanced(true), []);

  useEffect(() => {
    if (!enhanced || editor.current === null || textarea.current === null)
      return;
    /**
     * Seed the editor from the textarea, which is the one place the current
     * value lives. A description stored as prose is turned into paragraphs
     * once, here — from this point on the host is editing rich content, and
     * the hidden format field below says so.
     */
    const html =
      defaultFormat === "html" ? defaultBody : paragraphsFrom(defaultBody);
    editor.current.innerHTML = html;
    textarea.current.value = html;
  }, [enhanced, defaultBody, defaultFormat]);

  /** Copy the editor into the field that actually posts. */
  function sync() {
    if (editor.current === null || textarea.current === null) return;
    textarea.current.value = editor.current.innerHTML;
  }

  function run(tool: Tool) {
    if (tool.command === "createLink") {
      const url = window.prompt("Link to which address?");
      if (url === null || url.trim() === "") return;
      document.execCommand("createLink", false, url.trim());
    } else {
      document.execCommand(tool.command, false, tool.value);
    }
    editor.current?.focus();
    sync();
  }

  const hintId = "description-hint";
  const invalid = errorMessageId !== undefined;
  /**
   * The hint first and the refusal second: what the box is for, then what is
   * wrong with what is in it. Both the textarea and the editor region point
   * here, because at any moment one of them is the thing the host is typing
   * into.
   */
  const describedBy = [hintId, errorMessageId]
    .filter((id): id is string => id !== undefined)
    .join(" ");

  return (
    <div className="flex flex-col gap-1.5">
      {/*
        When the editor is on, the thing the host types into is the
        `contenteditable` region below, not the hidden textarea — and a
        `htmlFor` pointing at a hidden control would send a click nowhere. The
        region names itself with `aria-labelledby` against this element's id
        instead, which is how a `role="textbox"` that is not an input gets a
        name.
      */}
      <label
        className="text-sm font-medium text-foreground"
        htmlFor={enhanced ? undefined : "description"}
        id="description-label"
      >
        Description (optional)
      </label>

      {enhanced ? (
        <div
          role="toolbar"
          aria-label="Formatting"
          aria-controls="description-editor"
          className="flex flex-wrap gap-1"
        >
          {TOOLS.map((tool) => (
            <button
              key={tool.label}
              type="button"
              className={BUTTON}
              title={tool.label}
              aria-label={tool.label}
              /*
               * `onMouseDown` with the default prevented, because a plain
               * click moves focus out of the editor and takes the selection
               * with it — and the selection is the thing the command acts on.
               */
              onMouseDown={(mouse) => mouse.preventDefault()}
              onClick={() => run(tool)}
            >
              <tool.icon aria-hidden className="size-4" />
            </button>
          ))}
        </div>
      ) : null}

      {/*
        The field that posts, in every case. Hidden rather than removed once
        the editor is up: a hidden input is still submitted, and keeping one
        field name means there is only ever one value in the request.
      */}
      <textarea
        ref={textarea}
        id="description"
        name="description"
        rows={6}
        /*
         * With no editor the host is typing prose, and the server's limit is
         * 5000 characters of prose — so the box stops them there rather than
         * letting them write 8000 words and refusing it on submit. Once the
         * editor is on, this field holds markup the host never sees a
         * character count of, and the limit it must not trip is the markup's
         * own size; the 5000 is then applied to the text inside it, server
         * side, where the tags can be subtracted first.
         */
        maxLength={enhanced ? 20_000 : 5000}
        defaultValue={defaultBody}
        hidden={enhanced}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        className={BOX}
        placeholder="Food from 6, fireworks at 8. Bring a dish if you can."
      />

      {enhanced ? (
        <div
          ref={editor}
          id="description-editor"
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-labelledby="description-label"
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          className={cn(BOX, RICH_TEXT_CLASS)}
          onInput={sync}
          onBlur={sync}
        />
      ) : null}

      <p className="text-xs text-muted-foreground" id={hintId}>
        {enhanced
          ? "Bold, italic, a heading, lists and links. Up to 5000 characters of text; the formatting does not count towards it. Anything the app cannot safely show a guest is removed when you save."
          : "Up to 5000 characters. Plain text — the formatting toolbar needs JavaScript, and this box works without it."}
      </p>

      <input
        type="hidden"
        name="descriptionFormat"
        value={enhanced ? "html" : defaultFormat}
      />
    </div>
  );
}
