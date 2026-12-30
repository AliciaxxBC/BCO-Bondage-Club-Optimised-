import { describe, it, expect, vi } from 'vitest';
import { BCO_LIMITS } from '../../src/shared/constants.js';

vi.mock('../../src/optimisations/images/index.js', () => ({
  createImageWarmController: vi.fn(() => ({})),
}));

import { selectPreviewUrls } from '../../src/optimisations/warmup/index.js';

function makeAsset(name, options = {}) {
  const asset = {
    Name: name,
    DynamicGroupName: options.groupName ?? 'Cloth',
    Group: { Name: options.fallbackGroupName ?? 'Cloth', Family: options.family ?? 'Female3DCG' },
    DynamicPreviewImage: options.dynamicPreviewImage,
  };
  if (options.dynamicPreviewImage === undefined) {
    asset.DynamicPreviewImage = () => '';
  }
  return asset;
}

function makeWin(overrides = {}) {
  return {
    AssetGetPreviewPath: vi.fn((A) => {
      if (!A || !A.Group) throw new Error('missing group');
      return `Assets/${A.Group.Family || 'Female3DCG'}/${A.DynamicGroupName || A.Group.Name}/Preview`;
    }),
    CharacterAppearanceItemIsHidden: vi.fn(() => false),
    ...overrides,
  };
}

describe('warmup selectPreviewUrls', () => {
  it('builds DrawAssetPreview-compatible URLs in display order', () => {
    const win = makeWin();
    const C = { CharacterID: 'C1' };
    const items = [
      { Asset: makeAsset('Hoodie', { groupName: 'Cloth' }) },
      { Asset: makeAsset('Dress', { groupName: 'ClothLower' }) },
      { Asset: makeAsset('Crown', { groupName: 'ItemHead' }) },
    ];
    expect(selectPreviewUrls(win, C, items)).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Hoodie.png',
      'Assets/Female3DCG/ClothLower/Preview/Dress.png',
      'Assets/Female3DCG/ItemHead/Preview/Crown.png',
    ]);
    expect(win.AssetGetPreviewPath).toHaveBeenCalledTimes(3);
    expect(win.CharacterAppearanceItemIsHidden).toHaveBeenCalledWith('Hoodie', 'Cloth');
  });

  it('appends the DynamicPreviewImage suffix and passes the character argument', () => {
    const win = makeWin();
    const C = { CharacterID: 'C2' };
    const dynamicPreviewImage = vi.fn(function (arg) {
      expect(this).toBe(asset);
      expect(arg).toBe(C);
      return '_Custom';
    });
    const asset = makeAsset('Hoodie', { dynamicPreviewImage });
    expect(selectPreviewUrls(win, C, [{ Asset: asset }])).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Hoodie_Custom.png',
    ]);
    expect(dynamicPreviewImage).toHaveBeenCalledTimes(1);
  });

  it('uses an empty suffix when DynamicPreviewImage is missing', () => {
    const win = makeWin();
    const asset = makeAsset('Hoodie');
    delete asset.DynamicPreviewImage;
    expect(selectPreviewUrls(win, undefined, [{ Asset: asset }])).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Hoodie.png',
    ]);
  });

  it('caps the number of inspected items at IMAGE_WARM_MAX_PER_BUILD (27) by default', () => {
    const win = makeWin();
    const items = Array.from({ length: 40 }, (_, index) => ({
      Asset: makeAsset(`Item${index}`),
    }));
    const urls = selectPreviewUrls(win, {}, items);
    expect(BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD).toBe(27);
    expect(urls).toHaveLength(27);
    expect(urls[0]).toBe('Assets/Female3DCG/Cloth/Preview/Item0.png');
    expect(urls[26]).toBe('Assets/Female3DCG/Cloth/Preview/Item26.png');
    expect(win.AssetGetPreviewPath).toHaveBeenCalledTimes(27);
  });

  it('honours an explicit cap and ignores invalid caps', () => {
    const win = makeWin();
    const items = Array.from({ length: 10 }, (_, index) => ({
      Asset: makeAsset(`Item${index}`),
    }));
    expect(selectPreviewUrls(win, {}, items, 3)).toHaveLength(3);
    expect(selectPreviewUrls(win, {}, items, 0)).toHaveLength(items.length);
    expect(selectPreviewUrls(win, {}, items, Number.NaN)).toHaveLength(items.length);
  });

  it('deduplicates identical URLs within one selection', () => {
    const win = makeWin();
    const items = [
      { Asset: makeAsset('Hoodie') },
      { Asset: makeAsset('Hoodie') },
      { Asset: makeAsset('Dress') },
    ];
    expect(selectPreviewUrls(win, {}, items)).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Hoodie.png',
      'Assets/Female3DCG/Cloth/Preview/Dress.png',
    ]);
  });

  it('skips hidden items instead of warming their preview path', () => {
    const win = makeWin({
      CharacterAppearanceItemIsHidden: vi.fn((name) => name === 'Hoodie'),
    });
    const items = [
      { Asset: makeAsset('Hoodie') },
      { Asset: makeAsset('Dress') },
    ];
    expect(selectPreviewUrls(win, {}, items)).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Dress.png',
    ]);
  });

  it('passes DynamicGroupName or the Group.Name fallback to the hidden check', () => {
    const win = makeWin();
    const noDynamic = makeAsset('Hoodie');
    delete noDynamic.DynamicGroupName;
    selectPreviewUrls(win, {}, [{ Asset: noDynamic }]);
    expect(win.CharacterAppearanceItemIsHidden).toHaveBeenCalledWith('Hoodie', 'Cloth');

    const withDynamic = makeAsset('Hoodie', { groupName: 'ClothDynamic' });
    selectPreviewUrls(win, {}, [{ Asset: withDynamic }]);
    expect(win.CharacterAppearanceItemIsHidden).toHaveBeenLastCalledWith('Hoodie', 'ClothDynamic');
  });

  it('treats a throwing hidden check as not hidden and never throws', () => {
    const win = makeWin({
      CharacterAppearanceItemIsHidden: vi.fn(() => {
        throw new Error('hidden failed');
      }),
    });
    expect(selectPreviewUrls(win, {}, [{ Asset: makeAsset('Hoodie') }])).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Hoodie.png',
    ]);
  });

  it('skips malformed items and assets', () => {
    const win = makeWin();
    const items = [
      null,
      undefined,
      'not-an-item',
      {},
      { Asset: null },
      { Asset: [] },
      { Asset: { Name: '' } },
      { Asset: { Name: 42 } },
      { Asset: { Name: 'NoPath' } },
      { Asset: makeAsset('Valid') },
    ];
    const invalidPathAsset = makeAsset('Fails');
    invalidPathAsset.Group = null;
    invalidPathAsset.DynamicGroupName = undefined;
    // A missing Group makes the game's AssetGetPreviewPath throw; the item is skipped.
    expect(selectPreviewUrls(win, {}, items)).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Valid.png',
    ]);
    expect(selectPreviewUrls(win, {}, [{ Asset: invalidPathAsset }])).toEqual([]);
  });

  it('skips items whose preview path is missing, throwing or unsafe', () => {
    const asset = makeAsset('Hoodie');
    const winBadString = makeWin({ AssetGetPreviewPath: vi.fn(() => 42) });
    expect(selectPreviewUrls(winBadString, {}, [{ Asset: asset }])).toEqual([]);

    const winEmpty = makeWin({ AssetGetPreviewPath: vi.fn(() => '') });
    expect(selectPreviewUrls(winEmpty, {}, [{ Asset: asset }])).toEqual([]);

    const winThrows = makeWin({
      AssetGetPreviewPath: vi.fn(() => {
        throw new Error('path failed');
      }),
    });
    expect(selectPreviewUrls(winThrows, {}, [{ Asset: asset }])).toEqual([]);

    const winUnsafe = makeWin({
      AssetGetPreviewPath: vi.fn(() => 'Assets/Female3DCG/../Secret/Preview'),
    });
    expect(selectPreviewUrls(winUnsafe, {}, [{ Asset: asset }])).toEqual([]);

    const winBackslash = makeWin({
      AssetGetPreviewPath: vi.fn(() => 'Assets\\Female3DCG\\Cloth\\Preview'),
    });
    expect(selectPreviewUrls(winBackslash, {}, [{ Asset: asset }])).toEqual([]);

    const winScheme = makeWin({
      AssetGetPreviewPath: vi.fn(() => 'https://example.test/Preview'),
    });
    expect(selectPreviewUrls(winScheme, {}, [{ Asset: asset }])).toEqual([]);

    const winIcons = makeWin({
      AssetGetPreviewPath: vi.fn(() => 'Icons/Preview'),
    });
    expect(selectPreviewUrls(winIcons, {}, [{ Asset: asset }])).toEqual([
      'Icons/Preview/Hoodie.png',
    ]);
  });

  it('skips items whose DynamicPreviewImage throws or returns a non-string or unsafe suffix', () => {
    const win = makeWin();

    const throwing = makeAsset('A', {
      dynamicPreviewImage: () => {
        throw new Error('dynamic failed');
      },
    });
    const num = makeAsset('B', { dynamicPreviewImage: () => 7 });
    const traversal = makeAsset('C', { dynamicPreviewImage: () => '/../../x' });
    const good = makeAsset('D', { dynamicPreviewImage: () => '_Top' });
    expect(selectPreviewUrls(win, {}, [{ Asset: throwing }, { Asset: num }, { Asset: traversal }, { Asset: good }])).toEqual([
      'Assets/Female3DCG/Cloth/Preview/D_Top.png',
    ]);
  });

  it('skips names that produce an unsafe path', () => {
    const win = makeWin();
    expect(selectPreviewUrls(win, {}, [{ Asset: makeAsset('../Evil') }])).toEqual([]);
    expect(selectPreviewUrls(win, {}, [{ Asset: makeAsset('Sub/Item') }])).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Sub/Item.png',
    ]);
  });

  it('returns an empty list without a usable window, helper or items', () => {
    const items = [{ Asset: makeAsset('Hoodie') }];
    expect(selectPreviewUrls(null, {}, items)).toEqual([]);
    expect(selectPreviewUrls({}, {}, items)).toEqual([]);
    expect(selectPreviewUrls(makeWin(), {}, null)).toEqual([]);
    expect(selectPreviewUrls(makeWin(), {}, [])).toEqual([]);
    expect(selectPreviewUrls(makeWin(), {}, 'nope')).toEqual([]);
  });

  it('tolerates hostile item getters', () => {
    const win = makeWin();
    const hostile = {};
    Object.defineProperty(hostile, 'Asset', {
      get() {
        throw new Error('hostile getter');
      },
    });
    expect(selectPreviewUrls(win, {}, [hostile, { Asset: makeAsset('Hoodie') }])).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Hoodie.png',
    ]);
  });
});
