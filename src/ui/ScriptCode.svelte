<script lang="ts">
  import { onMount } from 'svelte'
  import { basicSetup } from 'codemirror'
  import { EditorState, Prec } from '@codemirror/state'
  import { EditorView, keymap, hoverTooltip } from '@codemirror/view'
  import { indentUnit, StreamLanguage, syntaxHighlighting, HighlightStyle } from '@codemirror/language'
  import { autocompletion } from '@codemirror/autocomplete'
  import { linter, lintGutter } from '@codemirror/lint'
  import { tags } from '@lezer/highlight'
  import { constants, marketKinds, metadata, reference } from '../lib/script/builtins'
  import { compile } from '../lib/script/compiler'
  import { limits, ScriptError } from '../lib/script/syntax'

  let { value, changed, run }: { value: string; changed: (value: string) => void; run: () => void } =
    $props()
  let host: HTMLDivElement
  let view: EditorView | undefined
  let applying = false
  const known = new Map(reference.map((item) => [item.name, item.usage]))
  const tokens = [
    ...reference.map((item) => ({ label: item.name, detail: item.usage, type: 'function' })),
    ...[...marketKinds.keys(), ...metadata, ...constants.keys()].map((label) => ({
      label,
      type: 'variable',
    })),
    ...['if', 'else', 'fn', 'var', 'true', 'false', 'na', 'and', 'or', 'not'].map((label) => ({
      label,
      type: 'keyword',
    })),
  ]
  const language = StreamLanguage.define({
    token: (stream) => {
      if (stream.eatSpace()) return null
      if (stream.match('//')) {
        stream.skipToEnd()
        return 'comment'
      }
      if (stream.match(/"(?:[^"\\]|\\.)*"?/)) return 'string'
      if (stream.match(/^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/)) return 'number'
      const word = stream.match(/^[A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)?/)
      if (word) {
        const name = (word as RegExpMatchArray)[0]
        if (known.has(name)) return 'builtin'
        if (marketKinds.has(name) || metadata.has(name) || constants.has(name)) return 'variableName'
        if (/^(if|else|fn|var|and|or|not)$/.test(name)) return 'keyword'
        if (/^(true|false|na)$/.test(name)) return 'atom'
        return null
      }
      stream.next()
      return null
    },
    languageData: { commentTokens: { line: '//' } },
  })
  const highlighting = HighlightStyle.define([
    { tag: tags.comment, color: '#8493a7', fontStyle: 'italic' },
    { tag: tags.string, color: 'var(--script-green)' },
    { tag: tags.number, color: 'var(--script-gold)' },
    { tag: [tags.keyword, tags.atom], color: 'var(--script-purple)' },
    { tag: tags.standard(tags.variableName), color: 'var(--script-blue)' },
    { tag: tags.variableName, color: 'var(--script-blue)' },
  ])
  onMount(() => {
    const editor = new EditorView({
      parent: host,
      doc: value,
      extensions: [
        basicSetup,
        language,
        syntaxHighlighting(highlighting),
        lintGutter(),
        indentUnit.of('    '),
        ...(matchMedia('(max-width: 720px)').matches ? [EditorView.lineWrapping] : []),
        EditorView.contentAttributes.of({
          'aria-label': 'Heartchart Script source',
          spellcheck: 'false',
          autocapitalize: 'off',
          autocorrect: 'off',
        }),
        EditorState.changeFilter.of(
          (transaction) =>
            transaction.newDoc.length <= limits.source ||
            transaction.newDoc.length < transaction.startState.doc.length,
        ),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !applying) changed(update.state.doc.toString())
        }),
        Prec.high(
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                run()
                return true
              },
            },
            {
              key: 'Enter',
              run: (editor) => {
                const { from, to } = editor.state.selection.main
                if (editor.state.selection.ranges.length !== 1) return false
                const line = editor.state.doc.lineAt(from)
                const prefix = line.text.slice(0, from - line.from)
                const indent = prefix.match(/^ */)?.[0] ?? ''
                const insert = '\n' + indent + (/^\s*(?:if\b|else\b)/.test(prefix) ? '    ' : '')
                editor.dispatch({
                  changes: { from, to, insert },
                  selection: { anchor: from + insert.length },
                  scrollIntoView: true,
                  userEvent: 'input',
                })
                return true
              },
            },
          ]),
        ),
        autocompletion({
          override: [
            (context) => {
              const token = context.matchBefore(/[A-Za-z_][\w.]*/)
              if (!token && !context.explicit) return null
              return { from: token?.from ?? context.pos, options: tokens, validFor: /^[\w.]*$/ }
            },
          ],
        }),
        hoverTooltip((editor, pos) => {
          const line = editor.state.doc.lineAt(pos)
          const index = pos - line.from
          const match = [...line.text.matchAll(/[A-Za-z_][\w.]*/g)].find(
            (word) => word.index! <= index && word.index! + word[0].length >= index,
          )
          const usage = match && known.get(match[0])
          if (!match || !usage) return null
          return {
            pos: line.from + match.index!,
            end: line.from + match.index! + match[0].length,
            create: () => {
              const dom = document.createElement('div')
              dom.className = 'cm-script-signature'
              dom.textContent = usage
              return { dom }
            },
          }
        }),
        linter(
          (editor) => {
            try {
              compile(editor.state.doc.toString())
              return []
            } catch (error) {
              if (!(error instanceof ScriptError)) return []
              const { offset, line, column, message } = error.diagnostic
              const from = Math.min(editor.state.doc.length, offset)
              return [
                {
                  from,
                  to: Math.min(from + 1, editor.state.doc.length),
                  severity: 'error',
                  message: line + ':' + column + ' ' + message,
                },
              ]
            }
          },
          { delay: 280 },
        ),
      ],
    })
    view = editor
    return () => {
      editor.destroy()
      view = undefined
    }
  })
  export function focusAt(offset: number) {
    if (!view) return
    const anchor = Math.max(0, Math.min(view.state.doc.length, offset))
    view.dispatch({ selection: { anchor }, scrollIntoView: true })
    view.focus()
  }
  $effect(() => {
    const next = value
    if (!view || next === view.state.doc.toString()) return
    applying = true
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } })
    applying = false
  })
</script>

<div class="code-surface" bind:this={host}></div>

<style>
  .code-surface {
    flex: 1;
    min-height: 0;
    height: 100%;
    overflow: hidden;
    background: var(--script-editor);
  }
  .code-surface :global(.cm-editor) {
    height: 100%;
    color: var(--ui-foreground);
    font-size: 13px;
  }
  .code-surface :global(.cm-scroller) {
    font-family: 'IBM Plex Mono', Consolas, monospace;
    line-height: 1.65;
  }
  .code-surface :global(.cm-content) {
    padding: 16px 0;
    caret-color: var(--user-accent, var(--purple));
  }
  .code-surface :global(.cm-gutters) {
    background: var(--script-editor);
    color: var(--muted);
    border-right: 1px solid var(--edge);
    padding-right: 4px;
  }
  .code-surface :global(.cm-activeLine),
  .code-surface :global(.cm-activeLineGutter) {
    background: color-mix(in srgb, var(--user-accent, var(--purple)) 7%, transparent);
  }
  .code-surface :global(.cm-tooltip),
  .code-surface :global(.cm-panels) {
    background: var(--panel);
    color: var(--ui-foreground);
    border-color: var(--edge);
  }
  .code-surface :global(.cm-script-signature) {
    padding: 6px 8px;
  }
  .code-surface :global(.cm-line) {
    padding-inline: 12px;
  }
  .code-surface :global(.cm-search input),
  .code-surface :global(.cm-search button) {
    background: var(--panel);
    color: var(--ui-foreground);
    border-color: var(--edge);
  }
  @media (max-width: 720px) {
    .code-surface :global(.cm-editor) {
      font-size: 16px;
    }
  }
</style>
