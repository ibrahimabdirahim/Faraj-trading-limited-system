// The last flex child of .content:has(.dash-fit) (see app/globals.css) — margin-top:auto there
// pushes this to the bottom of the viewport when the dashboard's own content is shorter than
// available height, and lets it sit right after the content (no dead space) when it isn't.
// Dashboard-only by construction: nothing outside app/(app)/page.tsx renders this component.
//
// Minimal legal copyright line only (2026-09-16 "Final Dashboard Cleanup & Footer Redesign") —
// the previous three-column brand/nav/tagline footer was removed entirely; every nav link it
// carried duplicated the sidebar's own navigation, and the brand block duplicated the header.
// `companyName` stays a prop (from settings.companyName, see app/(app)/page.tsx) rather than a
// hardcoded string, so this line never drifts from the company's actual configured name.
export default function DashboardFooter({ companyName }: { companyName: string }) {
  const year = new Date().getFullYear(); // datetime-audit: reviewed — copyright year only, not a business date
  return (
    <footer className="dash-footer">
      © {year} {companyName}. All rights reserved.
    </footer>
  );
}
