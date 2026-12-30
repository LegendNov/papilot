On the local computer, expand **Knowledge base** below **Library** in the sidebar. Choose **Writing style** or **Domain knowledge** to open that panel. Check the main file shown at the top before importing. Each project and main file pair has its own settings, access list, prompt overrides and notes. In-app file moves carry the identity with them. An external rename can require setting up a new library.

## Add and inspect sources

Papilot reads from both apps without changing either original library. You can keep the existing settings.

- **Zotero** — If Zotero is running and **Settings → Advanced → Allow other applications on this computer to communicate with Zotero** is enabled, Papilot tries the [local API](https://www.zotero.org/support/dev/web_api/v3/local_api) first. The local database still supplies linked PDFs, group identities and Better BibTeX keys. If the API is unavailable, Papilot reads the local database as before. A separately selected data directory takes priority. Connected accounts continue to use the Web API.
- **Obsidian** — For a connected vault folder, **Check updates** and applying changes try the [Obsidian CLI](https://obsidian.md/help/cli) when the app is running and its CLI is on the system path. Papilot verifies the vault path and reads missing or unavailable notes from the folder. Selecting files in a browser still uploads those files directly.

Use **Add sources** to choose local PDF, TeX, DOCX, Markdown, TXT or BibTeX files. Select related TeX files together. Only supplied files are available for include expansion. The converter does not run TeX. Complex macros, tables and multi-column layouts may need review. Scan-only PDFs need OCR first. DOCX import extracts the main document body.

**Zotero** uses the configuration under **Settings → Library**. Filter the available records and select PDFs, or a local item's annotations and notes, to import. **Obsidian** lets you pick a vault folder and select Markdown notes, or connect a vault folder on this computer with **Obsidian vault folder** and **Use**. Wiki links and frontmatter are cleaned into readable Markdown.

Imported Obsidian notes and Zotero PDFs, annotations and notes keep their source identity. After changing notes in the vault or items in Zotero, choose **Check updates** to see added vault notes and modified or removed imported sources before anything changes. New Zotero items are still chosen in the Zotero picker. Applying changes updates only the selected sources in place and keeps shared access, local notes and existing analysis; analysis of a modified source is marked as needing a reanalysis. Removing a source marks it missing without deleting your local notes. New vault notes are added to the current library (or both when **Add to both libraries** is checked). If the vault or Zotero cannot be read, its sources are reported as unavailable rather than removed.

The ordinary **Library** keeps cited PDFs. It does not automatically import them into either writing library. Successful writing-library imports create a Markdown copy without replacing the original. Identical imports can reuse the same source file.

Click a source to inspect or export `source.md`. You can write your own analysis and save it just for this paper. A nonempty local note takes precedence over generated notes. Clear it and save to use the generated version again. **Search** queries enabled entries locally. **Pin paragraphs** in a source marks individual source or analysis passages to include first in requests for that paper; **Pin once** includes a passage only in the next request that uses the library and removes it after it is injected. Pinned passages count toward the request budget and stay out when the source is disabled or changed.

Analysis is cached per text chunk, so updating a source and analyzing it again sends only changed chunks to the quick model unless **Reanalyze selected sources** is chosen. Agents can also search an enabled library on demand with the read-only `knowledge_search` tool.

## Choose what the model receives

- Domain knowledge starts in **Manual only**. Start a request with `@domain rolling bearing terminology` to request relevant passages. The Chinese markers `@领域知识库` and `@领域文献库` work the same way.
- Writing style starts **Off**. Choose **On demand** to match requests such as `Polish the Introduction`, or **Manual only** and start with `@style`. Provide analyzed patterns or your own style notes first. A `## General` heading supplies guidance when no specific section matches.
- Combine markers at the beginning, for example `@domain @style rewrite the bearing introduction`. An explicit marker cannot activate a library set to **Off**.

Routing uses local rules. Only matching requests search the index. Budgets are under **Settings → Writing libraries** and use estimated token counts, including application prompts. **Token budget** is the maximum for one request (default 900), **Polish / translation budget** caps polishing and translation tasks (default 500), and **Other tasks budget** caps other requests (default 1500). **Domain knowledge budget** and **Writing style budget** cap each library within a request (default 16000); when both libraries apply and their combined budgets exceed the request budget, that request budget is split in proportion to the two library budgets. Fields show auto-scaled units (`k` for thousands, `w` for ten-thousands, `M` for millions). Whole passages that cannot fit are skipped. These local estimates do not measure provider billing or the rest of the chat. No matching content means no added prompt.

**Analyze new** skips completed sources, and **Analyze updated** analyzes sources whose content changed since their last analysis while reusing unchanged chunks. Check the estimated input and call count before confirming. The configured quick model receives selected text in chunks. Deep analysis uses smaller chunks and can cost more. Pause and resume retain completed chunks. Cancel discards pending output. **Reanalyze selected sources** requires explicit selection and analyzes every chunk again. Generated notes include a model and learning prompt version identifier. Verify claims against the original.

## Sharing and prompts

Open the panel once in the destination paper so it appears in the sharing list. Select owned sources and a destination, then share. This grants access to the source and generated analysis. Local edits and paper prompts stay private. Revoke access before removing a shared original. Revocation stops future retrieval. It cannot retract earlier messages, exports or provider requests.

Under **Edit prompts**, choose learning or application in each library. The four files are `domain-learn.md`, `domain-apply.md`, `style-learn.md` and `style-apply.md`. Import or export Markdown, inspect the active text, or choose a history entry and save to restore it. Reset clears the selected override. A paper override wins over a confirmed personal default, then the built-in text. Saving changes neither calls a model nor reanalyzes existing material.

The `knowledge` folder beside the Papilot store contains the SQLite index, cached sources, generated and local Markdown, prompt history and job records. Removing an entry revokes access and is not secure erasure of cached files or backups. Keep this data private. No knowledge files need to be committed with the manuscript.
