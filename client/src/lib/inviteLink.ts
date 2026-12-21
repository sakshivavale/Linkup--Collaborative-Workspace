export function getInviteUrl(roomCode: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/join/${roomCode.trim().toUpperCase()}`;
}

function showInviteCopiedToast(message = 'Invite link copied!'): void {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById('linkup-invite-toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.id = 'linkup-invite-toast';
  toast.setAttribute('role', 'status');
  toast.textContent = message;
  toast.className =
    'fixed bottom-6 right-6 z-[100] px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold shadow-xl border border-emerald-500/40 animate-fade-in';
  document.body.appendChild(toast);

  window.setTimeout(() => {
    toast.remove();
  }, 2600);
}

export async function copyInviteLink(
  roomCode: string,
  onCopied?: (message: string) => void
): Promise<boolean> {
  if (!roomCode || typeof navigator === 'undefined' || !navigator.clipboard) {
    return false;
  }
  const url = getInviteUrl(roomCode);
  try {
    await navigator.clipboard.writeText(url);
    showInviteCopiedToast('Invite link copied!');
    onCopied?.('Invite link copied!');
    return true;
  } catch {
    return false;
  }
}
