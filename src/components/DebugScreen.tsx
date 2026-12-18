import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getDebugLog, formatDebugLog, clearDebugLog } from '../utils/debugLog';
import { isSyncEnabled, setSyncEnabled } from '../utils/syncSettings';

/**
 * Écran de diagnostic (`#/debug`).
 *
 * Il existe parce que le symptôme à diagnostiquer — un écran bloqué sur
 * « Chargement » — se produit surtout sur téléphone, où il n'y a pas de
 * console. Tout ce qu'il affiche est également disponible dans un navigateur
 * de bureau via `__tk.text()`.
 *
 * Volontairement sans style élaboré : c'est un outil, pas une page de l'app.
 */
export function DebugScreen() {
  const navigate = useNavigate();
  const [entries, setEntries] = useState(getDebugLog);
  const [sync, setSync] = useState(isSyncEnabled);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    const text = formatDebugLog();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // `clipboard` exige un contexte sécurisé et une permission : on retombe
      // sur un téléchargement, qui ne dépend de rien.
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      a.download = 'tiktaalik-diagnostic.txt';
      a.click();
    }
  };

  const toggleSync = () => {
    const next = !sync;
    setSyncEnabled(next);
    setSync(next);
  };

  return (
    <div style={styles.page}>
      <div style={styles.bar}>
        <button style={styles.btn} onClick={() => navigate('/')}>← Galerie</button>
        <strong style={{ fontSize: 15 }}>Diagnostic</strong>
      </div>

      <div style={styles.section}>
        <label style={styles.row}>
          <input type="checkbox" checked={sync} onChange={toggleSync} />
          <span>Synchronisation entre terminaux</span>
        </label>
        <p style={styles.note}>
          Désactivée par défaut : elle a fait disparaître des couches lors d'un essai
          réel. Ne l'active que pour tester, et exporte ta bibliothèque avant.
          Le changement prend effet au prochain rechargement.
        </p>
      </div>

      <div style={styles.section}>
        <div style={styles.row}>
          <button style={styles.btn} onClick={copy}>{copied ? 'Copié ✓' : 'Copier le journal'}</button>
          <button style={styles.btn} onClick={() => setEntries(getDebugLog())}>Rafraîchir</button>
          <button style={styles.btn} onClick={() => { clearDebugLog(); setEntries([]); }}>Vider</button>
        </div>
        <p style={styles.note}>{entries.length} entrée(s). La plus récente en bas.</p>
      </div>

      <pre style={styles.log}>
        {entries.length === 0
          ? 'Journal vide. Recharge l\'app : les étapes du démarrage s\'y inscriront.'
          : entries.map((e, i) => (
            <div key={i} style={styles.line}>
              <span style={styles.time}>{new Date(e.at).toISOString().slice(11, 19)}</span>
              <span style={styles.scope}>{e.scope}</span>
              <span>{e.message}</span>
              {e.data !== undefined && <span style={styles.data}>{JSON.stringify(e.data)}</span>}
            </div>
          ))}
      </pre>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  page: { minHeight: '100vh', background: '#fff', fontFamily: 'system-ui', padding: 12, boxSizing: 'border-box' },
  bar: { display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 },
  section: { marginBottom: 16, paddingBottom: 12, borderBottom: '1px solid #eee' },
  row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  note: { fontSize: 12, color: '#666', margin: '6px 0 0', lineHeight: 1.5 },
  btn: { padding: '6px 10px', fontSize: 13, border: '1px solid #ccc', borderRadius: 6, background: '#fafafa', cursor: 'pointer' },
  log: {
    fontSize: 11, lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
    background: '#fafafa', border: '1px solid #eee', borderRadius: 6, padding: 10, margin: 0,
  },
  line: { display: 'flex', gap: 6, flexWrap: 'wrap' },
  time: { color: '#999' },
  scope: { color: '#2a6ec9', minWidth: 46 },
  data: { color: '#888' },
};
