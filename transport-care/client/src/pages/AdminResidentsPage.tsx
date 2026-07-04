/**
 * Placeholder admin-only Residents page. It exists so the auth-002 role guard
 * has an admin-scoped route to protect (a super_admin visiting it is redirected
 * to /facilities). The full resident management UI is implemented in the
 * resident-* features.
 */
export default function AdminResidentsPage() {
  return (
    <div className="min-h-screen bg-slate-50 p-8">
      <h1 className="text-2xl font-bold text-slate-800">Residents</h1>
      <p className="mt-2 text-slate-500">Resident management coming soon.</p>
    </div>
  );
}
