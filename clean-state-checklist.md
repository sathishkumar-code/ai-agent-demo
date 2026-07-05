# Clean State Checklist — TransportCare

Run this before ending any session.

- [ ] The build passes (`npm run build` in both client/ and server/).
- [ ] The standard verification path passes (`npm run check` — lint + type-check + tests).
- [ ] Current progress is recorded in `PROGRESS.md` (session log entry added).
- [ ] Temporary debris (debug logs, console.log statements, stray TODOs) is cleared.
- [ ] The standard startup path still works (`npm run dev` starts both client and server).
- [ ] Feature state in `feature_list.json` reflects what is actually passing vs. unverified.
- [ ] No half-finished step is left undocumented (either complete and committed, or noted in PROGRESS.md).
- [ ] The next session can continue without manual repair.
