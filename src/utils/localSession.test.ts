import { describe, it, expect, beforeEach } from 'vitest';
import { rememberUser, getKnownUser, forgetUser, isPairingFresh, PAIRING_MAX_AGE_MS } from './localSession';

beforeEach(() => { localStorage.clear(); });

describe('localSession', () => {
  it('ne connaît personne sur un appareil neuf', () => {
    expect(getKnownUser()).toBeNull();
  });

  it('retient le compte et son libellé', () => {
    rememberUser('abc', 'Justine');
    const known = getKnownUser();
    expect(known?.sub).toBe('abc');
    expect(known?.label).toBe('Justine');
    expect(typeof known?.seenAt).toBe('number');
  });

  it('accepte un libellé absent — un compte sans nom ni e-mail reste un appairage', () => {
    rememberUser('abc', null);
    expect(getKnownUser()).toMatchObject({ sub: 'abc', label: null });
  });

  it('remplace l\'appairage précédent plutôt que de l\'accumuler', () => {
    rememberUser('abc', 'A');
    rememberUser('def', 'B');
    expect(getKnownUser()?.sub).toBe('def');
  });

  it('oublie l\'appareil sur déconnexion explicite', () => {
    rememberUser('abc', 'A');
    forgetUser();
    expect(getKnownUser()).toBeNull();
  });

  // Un marqueur corrompu ne doit pas empêcher l'application de démarrer :
  // l'appareil est simplement traité comme jamais appairé.
  it('traite un marqueur illisible comme une absence', () => {
    localStorage.setItem('tk_last_user', '{pas du json');
    expect(getKnownUser()).toBeNull();
  });

  it('traite un marqueur sans `sub` comme une absence', () => {
    localStorage.setItem('tk_last_user', JSON.stringify({ label: 'A' }));
    expect(getKnownUser()).toBeNull();
  });
});

describe('isPairingFresh', () => {
  const now = 1_700_000_000_000;
  const paired = (seenAt: number) => ({ sub: 'abc', label: 'A', seenAt });

  it('refuse un appareil jamais appairé', () => {
    expect(isPairingFresh(null, now)).toBe(false);
  });

  it('accepte un appairage du jour', () => {
    expect(isPairingFresh(paired(now - 60_000), now)).toBe(true);
  });

  it('accepte un appairage de 29 jours', () => {
    expect(isPairingFresh(paired(now - 29 * 24 * 60 * 60 * 1000), now)).toBe(true);
  });

  it('refuse un appairage de 31 jours — la session serveur n\'existe plus', () => {
    expect(isPairingFresh(paired(now - 31 * 24 * 60 * 60 * 1000), now)).toBe(false);
  });

  it('refuse exactement à la limite', () => {
    expect(isPairingFresh(paired(now - PAIRING_MAX_AGE_MS), now)).toBe(false);
  });

  // Une horloge en avance à l'écriture ne doit pas fermer l'accès d'un appareil
  // réellement appairé.
  it('accepte un horodatage futur plutôt que de le traiter comme périmé', () => {
    expect(isPairingFresh(paired(now + 86_400_000), now)).toBe(true);
  });
});
