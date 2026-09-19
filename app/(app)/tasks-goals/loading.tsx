// This route is a pure server-side redirect() to /tasks-goals/tasks (see page.tsx) — no data
// fetch happens here, so this fallback is only ever visible for a redirect-speed instant, if at
// all. Kept for completeness/consistency with every other route having a loading.tsx.
export default function Loading() {
  return null;
}
