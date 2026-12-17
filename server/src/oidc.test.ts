import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { needsRefresh, REFRESH_MARGIN_MS } from './oidc.js';
import type { SessionData } from './sessions.js';

const NOW = 1_700_000_000_000;

const data = (expiresAt: number): SessionData => ({
  accessToken: 'at',
  refreshToken: 'rt',
  accessTokenExpiresAt: expiresAt,
});

describe('needsRefresh', () => {
  test('non quand le jeton a encore largement cours', () => {
    assert.equal(needsRefresh(data(NOW + 300_000), NOW), false);
  });

  test('oui quand le jeton est déjà expiré', () => {
    assert.equal(needsRefresh(data(NOW - 1), NOW), true);
  });

  test('oui dans la marge, avant l\'expiration réelle', () => {
    // Sans marge, un jeton valable 10 s expirerait pendant l'appel qu'on
    // s'apprêtait à en faire.
    assert.equal(needsRefresh(data(NOW + 10_000), NOW), true);
  });

  test('bascule exactement à la marge', () => {
    assert.equal(needsRefresh(data(NOW + REFRESH_MARGIN_MS), NOW), true);
    assert.equal(needsRefresh(data(NOW + REFRESH_MARGIN_MS + 1), NOW), false);
  });

  test('traite une date d\'expiration absente comme expirée', () => {
    // `toSessionData` met 0 quand l'IdP omet `expires_in` : il faut alors
    // renouveler plutôt que de faire confiance à un jeton de durée inconnue.
    assert.equal(needsRefresh(data(0), NOW), true);
  });
});
