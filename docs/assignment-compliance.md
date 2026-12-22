# Assignment Compliance Checklist

Status key: ✅ implemented + automated evidence · 🟡 implemented, needs live credentials/manual evidence · ⏳ later phase by design

| Requirement | Implementation location | Test evidence | Status | Remaining dependency |
|---|---|---|---|---|
| Home, batch listing/detail, about | client `src/app/(page,batches,about)`, Stitch G1 tokens | build + API-state tests (server public list) | ✅ (data needs backend below) | crops/batches APIs now implemented (G7/G9) |
| Authentication (Better Auth + Google) | server `config/auth.ts`, client `auth-client.ts`/forms | mocked config/JWT tests; **no live Atlas/Google run** | 🟡 | Atlas URI, `BETTER_AUTH_SECRET/URL`, Google client (see README) |
| Roles user/operator/admin + middleware 401/403 | server `common/middleware/auth.ts`, `roles.ts` | `tests/auth.test.ts` (13 tests) | ✅ mocked JWKS | live token minting needs credentials |
| Operator verification before batching | `verifyOperator`, admin verify endpoints, guard screens | auth + admin + operator tests | ✅ | first-admin bootstrap (manual) |
| Crop management (admin CRUD, delete-safe) | server `modules/crops/*`, client admin crops page | `tests/admin.test.ts` | ✅ | — |
| Batch lifecycle Open→Dispatched→Delivered, Open→Cancelled | server `batch.service.ts` transitions, operator/admin UIs | `tests/operator.test.ts` incl. cancellation effects | ✅ | — |
| Buyer pre-order (pending, no stock change) | `POST /api/orders`, batch-detail widget → orders page | `tests/buyer.test.ts` | ✅ | — |
| SSLCommerz sandbox init + server validation + atomic decrement + refund_pending | server `sslcommerz.service.ts`, `payment.service.ts` | `tests/integrations.test.ts` with stateful model fakes + mock fetch | 🟡 mocked | sandbox store creds + public HTTPS callbacks; **no live payment run** |
| Duplicate callback safety | conditional claim + atomic decrement | integrations tests (duplicate IPN) | ✅ mocked | live sandbox concurrency run pending |
| Gemini AI assistant (server-only) | server `modules/ai/*` (REST, `x-goog-api-key` header), client chat UI | mocked-fetch + rate-limit tests | 🟡 mocked | `GEMINI_API_KEY`, `GEMINI_MODEL` |
| Search/filter/sort/server pagination | public batches + dashboard lists (9/page public) | integrations/buyer/operator/admin tests | ✅ | — |
| Dashboard statistics via aggregation | admin/operator/buyer stats services | admin/operator/buyer tests | ✅ | — |
| Buyer dashboard (overview/orders/payments/profile) | client `/dashboard/user/*`, server buyer APIs | buyer tests + build | ✅ | live data needs seed |
| Operator dashboard (overview/batches/orders/profile) | client `/dashboard/operator/*`, server operator APIs | operator tests + build | ✅ | — |
| Admin dashboard (overview/crops/users/batches/transactions/profile) | client `/dashboard/admin/*`, server admin APIs | admin tests + build | ✅ | — |
| Image hosting (ImgBB, server-only key) | server `modules/uploads/*`, batch form upload | mocked-fetch upload tests | 🟡 mocked | `IMGBB_API_KEY` |
| Seed data (≥8 crops, ≥2 verified operators, ≥10 batches mixed statuses, paid orders) | `scripts/seed.ts` + `seed-data.ts` (`npm run seed`) | `tests/seed-data.test.ts` (counts, sold-qty invariants) | ✅ script; **not executed** (no DB here) 🟡 | run against dev Atlas |
| Responsive UI (1440/768/390/375) | Tailwind breakpoints, mobile dashboards variants, drawer nav | production builds; visual check is manual | 🟡 | owner visual pass on `/design-preview`-equivalent routes |
| README + env documentation | both repos' `README.md`, `.env.example` files | — | ✅ | — |
| Deployment readiness | Vercel (client) + Node host (server) instructions in READMEs; exact-origin CORS/trusted origins | production builds | 🟡 not deployed | hosting accounts/domains (manual) |
| Notifications (derived feed, no sixth collection) | server `modules/notifications/*`; `users.notificationsLastReadAt` | `tests/notifications.test.ts` (role scoping, filters, mark-read, dedupe, empty feed, 401) | ✅ backend (frontend bell wiring is a later client milestone) | — |
| Git commit minimums (client ≥20, server ≥12) | milestone commits G1→G10 in both repos | `git log` in each repo | 🟡 Server reaches 12 with this correction commit; client is at 14 of 20 — remaining client commits must come from future meaningful work (deployment, E2E, manual-QA fixes), not filler commits | Future milestones |

## Honest evidence boundaries

- Automated tests run **without** Atlas: MongoDB/JWKS/SSLCommerz/Gemini/ImgBB are mocked or stubbed at the service boundary. Nothing in this table claims a live Atlas login, Google OAuth flow, sandbox payment, Gemini response, or deployment.
- Playwright E2E was not added (no browser infrastructure in this environment); user journeys are covered by API/service tests plus the manual checklist in the server README.
