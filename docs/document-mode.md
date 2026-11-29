# Document mode

> [!NOTE]
> Document mode is a Labs feature. Each account turns it on in **Settings → Labs**, or a
> self-hosted server turns it on for everyone with `DOC_MODE_ENABLED=true` on the API and
> worker. See [Configuration](./self-host-configuration.md).

Document mode answers with a document rather than a chat message. A bot drafts reports, memos,
proposals, letters and manuals in sections, edits one section without rewriting the rest, and
exports finished DOCX or PDF files to Space Drive.

The bot calls `doc_mode` when a request reads better as a document, and carries on in the same run.
Any document you would otherwise paste into a chat message belongs here: an invoice summary, a
project brief, a policy draft.

## Actions

| Action       | What it does                                                                     |
| ------------ | -------------------------------------------------------------------------------- |
| `inspect`    | Reads an existing document: headings, sections, tables, fields and placeholders. |
| `create`     | Drafts a new document from the request, following a template when one fits.      |
| `patch`      | Replaces or edits named sections, leaving the rest of the document as it was.    |
| `check`      | Runs the QA checks below and reports errors and warnings.                        |
| `export`     | Writes the finished file to Space Drive as `docx`, `pdf`, or `docx+pdf`.         |
| `template_*` | Lists, reads, saves and deletes the Space's document templates.                  |

Drafting is section by section, so "shorten the summary and leave the budget table alone" changes
one section and keeps the rest untouched. Exporting again after a change keeps one Space Drive file
with a new version instead of a duplicate.

## Document templates

A template is a document the Space reuses: a letterhead, a status report, a contract. Templates are
Space-scoped and stored in Space Drive, as Markdown, Typst, HTML or a `.docx` file. A `.docx`
template keeps its styles, headers and letterhead when it is filled.

Templates fill typed `{{variable}}` fields from the conversation or from data the bot looked up. The
template declares what each field must be (a date, a name, an amount), so a missing or mismatched
value is reported instead of filled with a guess. Text templates can also carry output rules, such
as forbidding a running footer, forbidding AI attribution, or forbidding placeholder text.

A routine can ask for the same template on each run, such as a weekly report with one layout and a
fresh table of numbers.

## Built-in QA checks

Every document is checked before it is delivered:

- Unrendered `{{tags}}` are errors: a template field that was not filled.
- Placeholder markers such as `TODO`, `TBD` or `Lorem ipsum` are warnings.
- Empty tables are warnings.
- Style rules from the template or the request are applied, such as no running footer and no AI
  attribution.
- DOCX and PDF files get structural checks: the file opens, its relationships resolve, a PDF has
  pages, and no page is blank.

`check` reports the same findings on demand. A document with errors is fixed and checked again
before it is exported; warnings are reported to you with the file.

## Turn-end document output

When a Document mode turn ends, the files it created, patched or exported are attached to the final
reply as file cards, so the document is in the chat rather than only on the bot's computer. A
**Document result** card next to them shows the template used, each file's version and page count,
and the QA status with the checks that failed, if any.

The card is a summary of that turn. Asking for another change produces a new version of the same
file, not a second copy.

## Works with or without a bot computer

Most of Document mode works on files in Space Drive and needs no bot computer. Turning the computer
on adds binary files and the checks that read them.

| Work                         | Without a bot computer                                         | With a bot computer                                 |
| ---------------------------- | -------------------------------------------------------------- | --------------------------------------------------- |
| `inspect`, `create`, `patch` | Text documents in Space Drive: Markdown, HTML or Typst source. | The same, plus a `.docx` template filled in place.  |
| `check`                      | Content and template checks on the source.                     | Adds OOXML and PDF structure checks.                |
| `export`                     | The source file, such as `.md`, `.html` or `.typ`.             | `.docx`, `.pdf`, or both, compiled on the computer. |
| `template_*`                 | Markdown, Typst and HTML templates.                            | Adds `.docx` templates from Space Drive.            |

A document that only needs to be written and checked can be drafted with the computer asleep. Ask
for DOCX or PDF when you need a file to open in a word processor or send to someone.
