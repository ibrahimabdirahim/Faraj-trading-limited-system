// The last flex child of .content:has(.dash-fit) (see app/globals.css) — margin-top:auto there
// pushes this to the bottom of the viewport when the dashboard's own content is shorter than
// available height, and lets it sit right after the content (no dead space) when it isn't.
// Dashboard-only by construction: nothing outside app/(app)/page.tsx renders this component.
export default function DashboardFooter() {
  return (
    <footer className="dash-footer">
      © {new Date().getFullYear()} Faraj Trading Limited · All rights reserved · <a href="/privacy">Privacy Policy</a>  
    </footer>
  );
}
