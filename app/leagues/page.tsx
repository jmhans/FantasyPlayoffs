import { redirect } from 'next/navigation';

// The league list is the home page now
export default function LeaguesRedirect() {
  redirect('/');
}
