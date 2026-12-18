import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Drawing } from '../types';
import { dbGetDrawing } from '../utils/db';
import { SketchScreen } from './SketchScreen';
import { setActiveDrawing } from '../utils/syncSettings';
import { logDebug } from '../utils/debugLog';

export function SketchScreenLoader() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) { navigate('/', { replace: true }); return; }
    logDebug('sketch', 'chargement du dessin', { id });
    dbGetDrawing(id)
      .then(d => {
        if (!d) { navigate('/', { replace: true }); return; }
        setDrawing(d);
        setLoading(false);
      })
      // ⚠️ Sans ce `catch`, une base injoignable laissait l'écran sur
      // « Chargement… » indéfiniment : la promesse était rejetée en silence et
      // `loading` ne redescendait jamais. Un écran sans issue est pire qu'une
      // erreur.
      .catch(e => {
        logDebug('sketch', 'échec du chargement', { message: String(e?.message ?? e) });
        setError(e instanceof Error ? e.message : 'Lecture impossible');
        setLoading(false);
      });
  }, [id, navigate]);

  // Tant que ce dessin est ouvert, la synchronisation n'y touche pas : elle
  // écraserait les traits en cours, ou serait écrasée par l'enregistrement
  // suivant.
  useEffect(() => {
    if (!id) return;
    setActiveDrawing(id);
    return () => setActiveDrawing(null);
  }, [id]);

  if (error) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, justifyContent: 'center', alignItems: 'center', height: '100vh', fontFamily: 'system-ui', padding: 24, textAlign: 'center' }}>
        <p>{error}</p>
        <p style={{ fontSize: 13, color: '#666' }}>
          Ton dessin n'est pas perdu : ne crée rien par-dessus, réessaie d'abord.
        </p>
        <button onClick={() => navigate('/')}>Retour à la galerie</button>
      </div>
    );
  }

  if (loading || !drawing) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh', fontFamily: 'system-ui' }}>
        Chargement…
      </div>
    );
  }

  return <SketchScreen key={drawing.id} drawing={drawing} onBack={() => navigate('/')} />;
}
