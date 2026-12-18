import { describe, it, expect, beforeEach } from 'vitest';
import { rememberUser, getKnownUser, forgetUser } from './localSession';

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
