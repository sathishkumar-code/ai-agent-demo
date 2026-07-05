/**
 * Facility settings landing page (admin only). The app-shell "Settings" nav item
 * (layout-001) routes here. It is intentionally a lightweight placeholder — the
 * transport-type and facility configuration screens are owned by later features;
 * this page gives the navigation item a valid destination today.
 */
export default function SettingsPage() {
  return (
    <div className="p-8">
      <h1 className="text-2xl font-bold text-slate-800">Settings</h1>
      <p className="mt-2 text-slate-500">
        Facility settings will appear here.
      </p>
    </div>
  );
}
