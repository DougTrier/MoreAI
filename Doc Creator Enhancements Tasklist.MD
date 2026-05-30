# Doc Creator Enhancements Tasklist
*Owner: Doug Trier / Trier OS*
*Created: 2026-05-30*
*Source: ChatGPT design review + session discussion*

---

## PHILOSOPHY

The Doc Creator should become an **operational memory system**, not just a document generator.
Every document created should make the next one faster. The profile accumulates knowledge.
The AI spends less time interviewing and more time finishing.

> "The first document is work. The hundredth document feels like the system already knows what you're trying to do and is simply helping you finish it."

---

## SECTION 1 — Profile Confidence Meter

Show the user how complete their profile is and what's missing.
The richer the profile, the fewer questions the AI needs to ask.

- [x] **DCE-1-1** Profile completeness score (0–100%) calculated from filled fields
  - Core fields (name, email, phone, company): 40% of score
  - Professional fields (title, bio, website, LinkedIn): 30% of score
  - Assets (signature, logo/avatar): 20% of score
  - Work history entries: 10% of score
- [x] **DCE-1-2** Completeness displayed on profile tile in selection screen
  - Green ring around avatar: ≥80% complete
  - Yellow ring: 50–79%
  - Gray ring: <50%
- [x] **DCE-1-3** "Optimize Profile" prompt shown when completeness < 60%:
  - "Your profile is 42% complete. Add your bio and signature to get better document results."
  - Shows exactly which fields are missing
- [x] **DCE-1-4** When completeness ≥ 90%, show in interview:
  - "Your profile is highly optimized. I'll use your stored information to minimize questions."
- [x] **DCE-1-5** Per-document-type completeness — highlight profile gaps relevant to the selected type
  - Resume selected → flag missing work history, bio, LinkedIn
  - Network diagram selected → flag missing company, department, site code

---

## SECTION 2 — Reusable Facts Vault

Structured, user-verified knowledge attached to a profile.
Not free-form memory — curated facts the AI can pull from instead of asking.

- [x] **DCE-2-1** Facts Vault panel in profile settings (accessible from workspace header)
  - Two columns: Fact (label) | Value (editable text)
  - Categories: Technical Skills, Certifications, Tools Used, Projects, Sites Managed, Clients
- [x] **DCE-2-2** AI can add to vault during interview:
  - When user mentions a new technology, project, or client → "Want me to remember that for future documents?"
  - User confirms → fact stored in vault
- [x] **DCE-2-3** Vault facts injected into AI system prompt automatically
  - System prompt includes: "Known facts about this user: [vault contents]"
  - AI skips asking about anything already in the vault
- [x] **DCE-2-4** User can edit or delete any fact (prevents memory drift)
- [x] **DCE-2-5** Vault entries shown as chips with × remove button
- [x] **DCE-2-6** Facts vault stored encrypted with profile in `doc_profiles` table (new JSON field)
- [x] **DCE-2-7** Vault pre-populated from profile fields on first use:
  - Company → "Works at [company]"
  - Title → "Role: [title]"
  - Bio → parsed into facts automatically

---

## SECTION 3 — "Use Previous Document" Mode

Reuse prior work as a starting point instead of starting from scratch every time.
Most business documents are variations of previous ones.

- [x] **DCE-3-1** When creating a new document of a type with prior versions, show:
  - "I found 12 previous resumes. How would you like to start?"
  - Options: Start Fresh | Use Previous Structure | Use Previous Style | Clone Last
- [x] **DCE-3-2** "Start Fresh" — clears canvas, begins new interview
- [x] **DCE-3-3** "Use Previous Structure" — loads block types from last version (headings/sections) but clears content → AI interviews to refill
- [x] **DCE-3-4** "Use Previous Style" — loads DocStyle settings (fonts, margins, colors) from last version → starts fresh interview but preserves formatting
- [x] **DCE-3-5** "Clone Last" — loads full content from last version → goes directly into Refinement mode
- [x] **DCE-3-6** Interview shortening when prior document exists:
  - AI already knows work history, so asks only "What's changed since your last resume?"
  - Only new or updated information is collected
- [x] **DCE-3-7** "What changed?" prompt shown on new document of existing type:
  - "You created an SOP for this process on 2026-03-15. What has changed since then?"
  - Answer drives the delta between versions

---

## SECTION 4 — Organizational Standards

Company-level profile that all users in an organization share.
Ensures every employee produces documents that match company standards automatically.

- [x] **DCE-4-1** "Company Profile" type — separate from personal profiles
  - Company name, logo, colors (primary, secondary, accent)
  - Standard header layout, standard footer text
  - Standard disclaimer language (legal, confidentiality)
  - Document templates per type (Resume, SOP, Proposal, etc.)
- [x] **DCE-4-2** Personal profile can link to a Company Profile
  - "Use company standards for headers, footers, and branding"
  - Personal PIN still required; company profile is shared separately
- [x] **DCE-4-3** Company logo auto-inserted into document headers
- [x] **DCE-4-4** Company accent colors override personal colors when linked
- [x] **DCE-4-5** Standard disclaimer text appended to specified document types (e.g. NDAs, Proposals)
- [x] **DCE-4-6** Company Profile stored in separate `doc_company_profiles` table (migration 0302)
  - No PIN required to read; PIN required to edit
  - Shared across all personal profiles that link to it

---

## SECTION 5 — Knowledge Sources Per Document Type

Trusted source files attached to a profile, automatically available for specific document types.
No manual re-attachment every session.

- [x] **DCE-5-1** Per-type source library in profile settings
  - "For Network Documentation, always attach: Datto exports, previous scans"
  - "For Resumes, always attach: my LinkedIn PDF, job-postings folder"
- [x] **DCE-5-2** Sources stored as file paths or URLs in profile
  - File paths resolved at document creation time (check file still exists)
  - URLs re-fetched each session
- [x] **DCE-5-3** Auto-loaded sources shown in source material zone at document start
  - Chip with source name, × to remove for this session only
  - AI summarizes them automatically (DOC-5-G-3 already handles this)
- [x] **DCE-5-4** AI uses source knowledge to skip questions it can already answer
  - If Datto export is attached → AI already knows device inventory, skips those questions
  - If LinkedIn PDF is attached → AI already knows work history
- [x] **DCE-5-5** "Manage Sources" button in source material zone → opens profile source settings

---

## SECTION 6 — "Why Am I Asking This?" Interview Transparency

Build trust by explaining what each interview question is for.
Users should never wonder why the AI wants certain information.

- [x] **DCE-6-1** Each AI interview question includes a "Used for:" note
  - Question: "What is the server hostname?"
  - Small gray text below: "Used for: asset inventory, network topology, future change tracking"
- [x] **DCE-6-2** Question annotations stored per document type in AI system prompt
  - Custom prompt section: "After each question, add (Used for: [purpose]) on a new line"
- [x] **DCE-6-3** User can click "Why?" tooltip on any interview question
  - Shows a brief explanation of how this data appears in the final document
- [x] **DCE-6-4** "Skip — already in my profile" button per question
  - Appears when the answer is likely in the facts vault
  - AI pre-fills the answer from vault, user confirms or corrects

---

## SECTION 7 — Document Playbooks

Save a complete document setup — type, tone, style, sources, sections — as a reusable playbook.
One click to recreate a specific document format with no setup.

- [x] **DCE-7-1** "Save as Playbook" button in document header
  - Captures: document type, tone, font/margin/page settings, section structure (block types), source attachments
  - Prompts for playbook name: "Doug Resume — Technical Roles"
- [x] **DCE-7-2** Playbooks stored per profile in `doc_playbooks` table (migration 0303)
  - Fields: id, profile_id, name, doc_type, style_json, section_structure_json, source_paths, created_at
- [x] **DCE-7-3** "Run Playbook" button on document type selector
  - Shows list of saved playbooks for the selected type
  - Selecting a playbook pre-loads all settings and starts the interview
- [x] **DCE-7-4** Playbook management panel: list, rename, delete playbooks
- [x] **DCE-7-5** Shared playbooks — export a playbook as a `.json` file, import on another profile
  - Useful for distributing company-standard document formats

---

## SECTION 8 — Adaptive Interview (Profile-Aware)

The interview shortens the more the profile knows.
Questions the AI can answer from the vault are skipped automatically.

- [x] **DCE-8-1** Interview pre-analysis — before asking any questions, AI checks:
  - Profile completeness
  - Facts vault contents
  - Previous documents of same type
  - Attached sources
  - Then plans the shortest possible interview
- [x] **DCE-8-2** "Pre-filled from profile" indicator on questions answered from vault
  - Shows the pre-filled answer with a small "✓ From profile" badge
  - User confirms or overrides
- [x] **DCE-8-3** Interview length estimate shown before starting:
  - "Based on your profile, this will take approximately 3 questions (down from 8)"
- [x] **DCE-8-4** Progressive profile enrichment — every interview answer that adds new information
  offers to update the facts vault:
  - "You mentioned 'Heritage MDM project' — want me to remember this for future documents?"

---

## SECTION 9 — Document Intelligence (Long-Term Learning)

Over time the system recognizes patterns in a user's documents and applies them automatically.

- [x] **DCE-9-1** Style preference learning — after 5+ documents, detect consistent style choices:
  - "You always use Georgia 11pt. Setting that as your default."
  - "You always include a VLAN table in network docs. Pre-inserting that section."
- [x] **DCE-9-2** Terminology learning — track common technical terms and proper nouns used:
  - "Example Orchard", "Fortigate", "Datto", "Heritage project"
  - Pre-suggest these in interview answers and documents
- [x] **DCE-9-3** Section preference learning — detect which sections appear in every document of a type:
  - "Your resumes always have: Summary, Skills, Experience, Certifications"
  - Pre-create those sections before interview starts
- [x] **DCE-9-4** "Pattern detected" notification shown to user:
  - "I've noticed you always include revision history in schematics. Want me to add it automatically?"

---

## PRIORITY BUILD ORDER

| Phase | Items | What ships |
|---|---|---|
| E1 — Quick Wins | DCE-1, DCE-3-1/5/6/7 | Profile meter, "use previous" mode, "what changed?" |
| E2 — Facts Vault | DCE-2 | Reusable facts — biggest usability multiplier |
| E3 — Sources | DCE-5 | Per-type auto-sources — eliminates repeated attachment |
| E4 — Playbooks | DCE-7 | Save/run playbooks — one-click document setups |
| E5 — Why? | DCE-6 | Interview transparency — builds user trust |
| E6 — Org Standards | DCE-4 | Company-level profiles — enterprise readiness |
| E7 — Adaptive | DCE-8 | Shorter interviews based on profile knowledge |
| E8 — Learning | DCE-9 | Long-term pattern recognition — "the hundredth use" |

---

*Status legend:*
- `[ ]` Not started
- `[~]` In progress
- `[x]` Complete
