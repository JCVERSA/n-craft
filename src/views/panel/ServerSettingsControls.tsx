import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { AlertTriangle, Clock3, Save, Settings2, ShieldCheck } from 'lucide-react';
import { NetherCard } from '../../components/NetherCard.tsx';
import type { AdvancedBedrockPatch, AdvancedBedrockSnapshot, RuntimeSettingsPatch, RuntimeSettingsSnapshot } from '../../types/backend.ts';
import { apiRequest } from './panelHelpers.ts';
import './ServerSettingsControls.css';

const ADVANCED_FIELDS = [
  { key: 'tickDistance', label: 'Distance de simulation (tick-distance)', min: 4, max: 12, helper: 'Chunks simulés autour des joueurs.' },
  { key: 'playerIdleTimeout', label: 'Inactivité avant exclusion (minutes)', min: 0, max: 2147483647, helper: '0 désactive l’exclusion pour inactivité.' },
  { key: 'compressionThreshold', label: 'Seuil de compression réseau', min: 0, max: 65535, helper: 'Taille minimale du paquet à compresser.' },
] as const;
type AdvancedDraft = Record<keyof AdvancedBedrockPatch, string>;
const blankAdvanced = (): AdvancedDraft => ({ tickDistance: '', playerIdleTimeout: '', compressionThreshold: '', texturePackRequired: '' });
function advancedDraft(snapshot: AdvancedBedrockSnapshot): AdvancedDraft {
  const values = snapshot.values;
  return values ? {
    tickDistance: values.tickDistance === null ? '' : String(values.tickDistance),
    playerIdleTimeout: values.playerIdleTimeout === null ? '' : String(values.playerIdleTimeout),
    compressionThreshold: values.compressionThreshold === null ? '' : String(values.compressionThreshold),
    texturePackRequired: values.texturePackRequired === null ? '' : String(values.texturePackRequired),
  } : blankAdvanced();
}

export function AdvancedBedrockControls({ canOperate, locked, version, world }: { canOperate: boolean; locked: boolean; version: string | null; world: string | null }) {
  const [snapshot, setSnapshot] = useState<AdvancedBedrockSnapshot | null>(null);
  const [draft, setDraft] = useState<AdvancedDraft>(blankAdvanced);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setSnapshot(null); setFeedback(''); setError('');
    void apiRequest<AdvancedBedrockSnapshot>('/api/server/settings/bedrock-advanced')
      .then((result) => { if (current) { setSnapshot(result); setDraft(advancedDraft(result)); } })
      .catch((reason: Error) => { if (current) setError(reason.message); });
    return () => { current = false; };
  }, [version, world]);
  const original = useMemo(() => snapshot ? advancedDraft(snapshot) : blankAdvanced(), [snapshot]);
  const changed = (Object.keys(draft) as Array<keyof AdvancedBedrockPatch>).some((key) => draft[key] !== original[key] && draft[key] !== '');
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (!snapshot || busy) return;
    const patch: AdvancedBedrockPatch = {};
    for (const field of ADVANCED_FIELDS) {
      if (draft[field.key] !== '' && draft[field.key] !== original[field.key]) patch[field.key] = Number(draft[field.key]);
    }
    if (draft.texturePackRequired !== '' && draft.texturePackRequired !== original.texturePackRequired) patch.texturePackRequired = draft.texturePackRequired === 'true';
    if (!Object.keys(patch).length) return;
    setBusy(true); setError(''); setFeedback('');
    try {
      const result = await apiRequest<{ settings: AdvancedBedrockSnapshot | null; changed: boolean; backupName: string | null; auditRecorded: boolean | null; readbackWarning: string | null }>('/api/server/settings/bedrock-advanced', { method: 'PUT', body: JSON.stringify(patch) });
      setSnapshot(result.settings); if (result.settings) setDraft(advancedDraft(result.settings));
      setFeedback(`${result.changed ? 'Enregistré. Les valeurs prendront effet au prochain démarrage Bedrock.' : 'Aucun changement.'}${result.backupName ? ` Sauvegarde précédente : ${result.backupName} dans le dossier Bedrock.` : ''}${result.auditRecorded === false ? ' Attention : le journal d’audit n’a pas pu être enregistré.' : ''}${result.readbackWarning ? ` Attention : ${result.readbackWarning}` : ''}`);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  return <NetherCard title="Options Bedrock avancées" eyebrow="PROPRIÉTÉS DE L’INSTANCE" description="Ces options concernent server.properties pour l’instance entière, pas les réglages propres à un monde." icon={Settings2} accent="portal" className="server-settings-card">
    <p className="server-settings-note">Arrête Bedrock et évite toute modification manuelle simultanée du fichier. Une sauvegarde du fichier est conservée avant chaque changement. Vérifie la compatibilité avec ta version Bedrock : une clé absente n’est proposée que pour des versions documentées. Les options simulation-distance et level-type ne sont pas proposées : leur prise en charge Bedrock n’est pas confirmée.</p>
    {snapshot?.issues.map((issue) => <p className="server-settings-warning" key={issue}><AlertTriangle size={14} />{issue}</p>)}
    {!canOperate && <p className="server-settings-note">La modification est réservée aux comptes operator, admin et owner.</p>}
    {locked && canOperate && <p className="server-settings-note">Arrête Bedrock et attends la fin des autres opérations avant d’enregistrer.</p>}
    <form onSubmit={(event) => { void save(event); }} className="server-settings-form">
      <div className="server-settings-grid">
        {ADVANCED_FIELDS.map((field) => <label key={field.key} className="server-settings-field">
          <span>{field.label}</span>
          <input type="number" step="1" min={field.min} max={field.max} placeholder="Non défini dans le fichier" value={draft[field.key]}
            disabled={!snapshot?.writable.includes(field.key) || locked || !canOperate || busy}
            onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })} />
          <small>{field.helper}</small>
        </label>)}
        <label className="server-settings-field"><span>Pack de textures obligatoire</span>
          <select value={draft.texturePackRequired} disabled={!snapshot?.writable.includes('texturePackRequired') || locked || !canOperate || busy}
            onChange={(event) => setDraft({ ...draft, texturePackRequired: event.target.value })}>
            <option value="">Non défini dans le fichier</option><option value="true">Oui</option><option value="false">Non</option>
          </select><small>Oblige les joueurs à accepter le pack utilisé.</small>
        </label>
      </div>
      {error && <p role="alert" className="server-settings-error">{error}</p>}
      {feedback && <p role="status" className="server-settings-success">{feedback}</p>}
      <div className="server-settings-actions">
        <button type="submit" className="nether-btn nether-btn--primary" disabled={!snapshot?.available || locked || !canOperate || busy || !changed}><Save size={15} />{busy ? 'Enregistrement…' : 'Enregistrer les options'}</button>
        <button type="button" className="nether-btn nether-btn--quiet" disabled={busy} onClick={() => {
          setError(''); setFeedback('');
          void apiRequest<AdvancedBedrockSnapshot>('/api/server/settings/bedrock-advanced')
            .then((next) => { setSnapshot(next); setDraft(advancedDraft(next)); })
            .catch((reason: Error) => setError(reason.message));
        }}>Actualiser</button>
      </div>
    </form>
  </NetherCard>;
}

const RUNTIME_FIELDS = [
  { key: 'provider', env: 'TUNNEL_PROVIDER', label: 'Fournisseur de tunnel' },
  { key: 'restartEnabled', env: 'BDS_RESTART_ENABLED', label: 'Redémarrage quotidien' },
  { key: 'restartTime', env: 'BDS_RESTART_TIME', label: 'Heure locale' },
  { key: 'restartTimeZone', env: 'BDS_RESTART_TIMEZONE', label: 'Fuseau horaire IANA' },
  { key: 'restartWarningMinutes', env: 'BDS_RESTART_WARNING_MINUTES', label: 'Préavis (minutes)' },
] as const;
type RuntimeField = typeof RUNTIME_FIELDS[number]['key'];
type RuntimeDraft = Record<RuntimeField, string>;
function runtimeDraft(snapshot: RuntimeSettingsSnapshot): RuntimeDraft {
  return Object.fromEntries(RUNTIME_FIELDS.map(({ key }) => [key, String(snapshot.stored?.[key] ?? snapshot.active[key])])) as RuntimeDraft;
}
function runtimeValue(key: RuntimeField, value: string): string | number | boolean {
  return key === 'restartEnabled' ? value === 'true' : key === 'restartWarningMinutes' ? Number(value) : value;
}

export function RuntimeSettingsControls({ canAdmin }: { canAdmin: boolean }) {
  const [snapshot, setSnapshot] = useState<RuntimeSettingsSnapshot | null>(null);
  const [draft, setDraft] = useState<RuntimeDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const load = useCallback(async () => {
    const next = await apiRequest<RuntimeSettingsSnapshot>('/api/server/settings/runtime');
    setSnapshot(next); setDraft(runtimeDraft(next));
  }, []);
  useEffect(() => {
    if (!canAdmin) return;
    let current = true;
    void apiRequest<RuntimeSettingsSnapshot>('/api/server/settings/runtime')
      .then((next) => { if (current) { setSnapshot(next); setDraft(runtimeDraft(next)); } })
      .catch((reason: Error) => { if (current) setError(reason.message); });
    return () => { current = false; };
  }, [canAdmin]);
  const send = async (patch: RuntimeSettingsPatch) => {
    setBusy(true); setError(''); setFeedback('');
    try {
      const result = await apiRequest<{ changed: boolean; settings: RuntimeSettingsSnapshot | null; auditRecorded: boolean | null; readbackWarning: string | null; persistenceWarning: string | null }>('/api/server/settings/runtime', { method: 'PUT', body: JSON.stringify(patch) });
      setSnapshot(result.settings); setDraft(result.settings ? runtimeDraft(result.settings) : null);
      setFeedback(`${!result.changed ? 'Aucun changement.' : result.persistenceWarning ? 'Enregistré avec avertissement ; une vérification est nécessaire avant redémarrage.' : 'Enregistré. Redémarre le panneau pour appliquer les changements.'}${result.auditRecorded === false ? ' Attention : le journal d’audit n’a pas pu être enregistré.' : ''}${result.persistenceWarning ? ` Attention : ${result.persistenceWarning}` : ''}${result.readbackWarning ? ` Attention : ${result.readbackWarning}` : ''}`);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  const save = (event: FormEvent) => {
    event.preventDefault(); if (!draft || !snapshot) return;
    const original = runtimeDraft(snapshot);
    const patch = Object.fromEntries(RUNTIME_FIELDS.filter(({ key, env }) => draft[key] !== original[key] && !snapshot.externallyConfigured.includes(env)).map(({ key }) => [key, runtimeValue(key, draft[key])])) as RuntimeSettingsPatch;
    if (Object.keys(patch).length) void send(patch);
  };
  const anyChanges = Boolean(draft && snapshot && RUNTIME_FIELDS.some(({ key, env }) => draft[key] !== runtimeDraft(snapshot)[key] && !snapshot.externallyConfigured.includes(env)));
  return <NetherCard title="Tunnel et redémarrage quotidien" eyebrow="CONFIGURATION DU PANNEAU" description="Paramètres de démarrage protégés ; le panneau actif continue d’utiliser ses valeurs actuelles jusqu’à son redémarrage." icon={Clock3} accent="portal" className="server-settings-card">
    {!canAdmin ? <p className="server-settings-note"><ShieldCheck size={14} /> Réservé aux comptes admin et owner.</p> : <>
      <p className="server-settings-note">Les choix sont stockés séparément ; .env et ses secrets ne sont pas modifiés. Les variables imposées par l’hébergeur priment. Si une valeur .env change après l’enregistrement, son choix du panneau est suspendu jusqu’à revalidation. Le fournisseur peut nécessiter une installation et une authentification manuelles.</p>
      {snapshot && !snapshot.editable && <p className="server-settings-warning"><AlertTriangle size={14} />{snapshot.error}</p>}
      <form onSubmit={save} className="server-settings-form">
        {snapshot && draft && <div className="server-settings-grid">
          {RUNTIME_FIELDS.map(({ key, env, label }) => {
            const external = snapshot.externallyConfigured.includes(env);
            const conflict = snapshot.conflicts.includes(env);
            const disabled = !snapshot.editable || external || busy;
            const update = (value: string) => setDraft({ ...draft, [key]: value });
            return <div key={key} className="server-settings-field">
              <label htmlFor={`runtime-${key}`}>{label}</label>
              {key === 'provider' ? <select id={`runtime-${key}`} value={draft[key]} disabled={disabled} onChange={(event) => update(event.target.value)}><option value="portwarp">Portwarp</option><option value="localtonet">Localtonet</option><option value="playit">Playit</option></select>
                : key === 'restartEnabled' ? <select id={`runtime-${key}`} value={draft[key]} disabled={disabled} onChange={(event) => update(event.target.value)}><option value="true">Activé</option><option value="false">Désactivé</option></select>
                  : <input id={`runtime-${key}`} type={key === 'restartTime' ? 'time' : key === 'restartWarningMinutes' ? 'number' : 'text'} min={key === 'restartWarningMinutes' ? 1 : undefined} max={key === 'restartWarningMinutes' ? 30 : undefined} required value={draft[key]} disabled={disabled} onChange={(event) => update(event.target.value)} />}
              <small>Actif : {String(snapshot.active[key])}{snapshot.stored?.[key] !== null && snapshot.stored ? ` · enregistré : ${String(snapshot.stored[key])}` : ''}</small>
              {external && <small className="server-settings-warning">Imposé par l’environnement de l’hébergeur.</small>}
              {conflict && <small className="server-settings-warning">.env a changé : choix suspendu au prochain démarrage.</small>}
              <div className="server-settings-inline">
                {conflict && !external && <button type="button" disabled={disabled} onClick={() => { void send({ [key]: runtimeValue(key, draft[key]) }); }}>Revalider ce choix</button>}
                {snapshot.stored?.[key] !== null && snapshot.stored && <button type="button" disabled={!snapshot.editable || busy} onClick={() => { void send({ [key]: null }); }}>Utiliser .env / défaut</button>}
              </div>
            </div>;
          })}
        </div>}
        {error && <p role="alert" className="server-settings-error">{error}</p>}
        {feedback && <p role="status" className="server-settings-success">{feedback}</p>}
        <div className="server-settings-actions"><button type="submit" className="nether-btn nether-btn--primary" disabled={!snapshot?.editable || busy || !anyChanges}><Save size={15} />{busy ? 'Enregistrement…' : 'Enregistrer pour le prochain démarrage'}</button>
          <button type="button" className="nether-btn nether-btn--quiet" disabled={busy} onClick={() => { setError(''); void load().catch((reason: Error) => setError(reason.message)); }}>Actualiser</button></div>
      </form>
    </>}
  </NetherCard>;
}
