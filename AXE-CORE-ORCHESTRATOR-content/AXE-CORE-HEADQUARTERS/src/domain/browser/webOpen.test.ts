import { describe, expect, it } from 'vitest';
import { directNaarSite, siteNaam, webOpenAdres } from './webOpen';

describe('webOpenAdres', () => {
  it('opent de site die Luka noemt, ook zonder adres', () => {
    expect(webOpenAdres('open de upcomers website')).toBe(directNaarSite('upcomers'));
    expect(webOpenAdres('kan je de website van The Upcomers openen?')).toBe(directNaarSite('Upcomers'));
    expect(webOpenAdres('ga naar de site van NOS')).toBe(directNaarSite('NOS'));
  });

  it('een adres in de zin gaat er letterlijk heen', () => {
    expect(webOpenAdres('open https://appleid.apple.com/account')).toBe('https://appleid.apple.com/account');
    expect(webOpenAdres('ga naar github.com.')).toBe('https://github.com');
    expect(webOpenAdres('open nos.nl/nieuws please')).toBe('https://nos.nl/nieuws');
  });

  it('laat tabs, Mac-apps en vragen met rust', () => {
    expect(webOpenAdres('open trading')).toBeNull();
    expect(webOpenAdres('open Spotify')).toBeNull();
    expect(webOpenAdres('open Notes.app')).toBeNull();
    expect(webOpenAdres('wat vind je van de website van Apple?')).toBeNull();
    expect(webOpenAdres('')).toBeNull();
  });

  it('haalt vulwoorden weg uit de naam', () => {
    expect(siteNaam('hey axe, open even de website van Bol voor mij')).toBe('Bol');
  });

  it('springt via !ducky meteen naar het eerste resultaat', () => {
    expect(directNaarSite('the upcomers')).toBe('https://duckduckgo.com/?q=!ducky%20the%20upcomers');
  });
});
