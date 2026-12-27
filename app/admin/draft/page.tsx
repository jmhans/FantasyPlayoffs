import { redirect } from 'next/navigation';

// Drafts belong to leagues now: the commissioner starts, restarts or deletes one on the league's page.
export default function AdminDraftPage() {
  redirect('/leagues');
}
