import { useState } from 'react';
import { NotebookPen, Save } from 'lucide-react';
import { NetherCard } from './NetherCard.tsx';

/** Separate from Pixel Studio and preferences; no server or account sync. */
export const LOCAL_QUICK_NOTE_KEY = 'ncraft-live-quick-note-v1';
const MAX_NOTE_LENGTH = 4000;

export function LocalQuickNote() {
  const [initial] = useState(() => {
    if (typeof window === 'undefined') return { text: '', error: '' };
    try { return { text: window.localStorage.getItem(LOCAL_QUICK_NOTE_KEY) ?? '', error: '' }; }
    catch { return { text: '', error: 'Note locale indisponible : le navigateur refuse l’accès au stockage.' }; }
  });
  const [draft, setDraft] = useState(initial.text);
  const [message, setMessage] = useState(initial.error);
  const [failed, setFailed] = useState(Boolean(initial.error));

  const save = () => {
    if (draft.length > MAX_NOTE_LENGTH) {
      setFailed(true);
      setMessage(`La note dépasse ${MAX_NOTE_LENGTH} caractères ; aucune modification enregistrée.`);
      return;
    }
    try {
      window.localStorage.setItem(LOCAL_QUICK_NOTE_KEY, draft);
      setFailed(false);
      setMessage('Note enregistrée dans ce navigateur uniquement.');
    } catch {
      setFailed(true);
      setMessage('Enregistrement impossible : la note modifiée reste seulement dans cette page.');
    }
  };

  return (
    <NetherCard title="Note rapide" eyebrow="STOCKAGE LOCAL · NON SYNCHRONISÉ" icon={NotebookPen} accent="portal">
      <div className="operations-settings-form">
        <p id="local-note-help" className="operations-muted">Texte en clair dans ce navigateur, partagé entre les comptes utilisant ce profil. Ne saisis ni mot de passe ni secret. Effacer les données du navigateur peut supprimer cette note.</p>
        <label className="nether-field" htmlFor="local-quick-note"><span>Note locale</span>
          <textarea id="local-quick-note" className="nether-input operations-textarea" rows={4} maxLength={MAX_NOTE_LENGTH}
            value={draft} aria-describedby="local-note-help" onChange={(event) => { setDraft(event.target.value); setMessage(''); setFailed(false); }} />
        </label>
        <button type="button" className="nether-btn nether-btn--quiet" onClick={save}><Save size={15} /> Enregistrer la note locale</button>
        {message && <p role={failed ? 'alert' : 'status'} className={failed ? 'inline-error' : 'operations-muted'}>{message}</p>}
      </div>
    </NetherCard>
  );
}
