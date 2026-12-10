# Source snapshot

This independent repository was initialized from the tracked tree of the original PJT-I posture belt project.

- Source commit: `68b510d66021c40497d4d0e4a59164f5825bcb84`
- Source tree: `43574d0908eea648621c76e7acc14d2b4297aa90`
- Inventory: [SOURCE_FILE_INVENTORY.tsv](SOURCE_FILE_INVENTORY.tsv). Each line lists the original Git mode, object type and object ID, followed by a tab and the repository-relative path.
- Runtime storage: `backend/web-data/` contains the independent web database and pending records. Local databases, pairing configuration, and the original source history were excluded from the snapshot.
- Dependencies: run `npm ci` in `web/` and `backend/`. The original tracked file inventory is retained for provenance.
