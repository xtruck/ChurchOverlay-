# Optional nature backdrop

The local overlay can play `nature-loop.mp4` as a muted, decorative background when its URL includes `?background=nature`. It is opt-in, served with the overlay assets, and never fetched from a third party at runtime. The card gallery has a matching Nature loop (local) background option. Browsers with reduced-motion enabled use a static nature-toned fallback instead of playing the clip.

## Footage source and license

- **Video:** Moody Mist Over Alpine Mountain Landscape
- **Creator:** Astrella Visuals
- **Pexels video ID:** 35573592
- **Source:** https://www.pexels.com/video/moody-mist-over-alpine-mountain-landscape-35573592/
- **License:** Pexels Free License. The listing permits use in apps and edits; attribution is optional.

The bundled loop is a local H.264 MP4 (1280 x 720, 16 seconds). No remote URL is used by the overlay or preview.

## Filmed backgrounds (section 147.4)

The `film-*` backgrounds are local loops picked in the dashboard's Overlay settings. Each one is `<film-id>.mp4` (1280 x 720, 25 fps, H.264, no audio, at most 16 seconds) plus `<film-id>.jpg`, the still shown when reduced motion is requested. They are produced from the original downloads with `node scripts/encode-film-backgrounds.mjs <folder>`. Nothing is fetched at runtime; a missing file shows the painted fallback.

All clips come from Pexels under the Pexels Free License (use in apps and edits allowed, attribution optional; the clips must not be resold unaltered on their own).

| Background | Pexels video ID | Creator |
|---|---|---|
| film-burning-bush | 9667144 | see the Pexels listing |
| film-light-rays | 18499673 | see the Pexels listing |
| film-misty-mountain | 4763084 | see the Pexels listing |
| film-starry-sky | 25621510 | see the Pexels listing |
| film-bokeh-lights | 29269150 | see the Pexels listing |
| film-dawn-mist | 29004648 | see the Pexels listing |
| film-calm-sea | 34413592 | see the Pexels listing |
| film-bread-wine | 10293721 | cottonbro studio |
| film-pentecost-flames | 14090582 | Orsys _tography |
| film-grapes | 3601124 | Daniel Reche |
| film-shepherd | 39095745 | Burak Bahadır Büyükkılınç |
| film-wheat-harvest | 4401518 | Sam E Di |
| film-oil-lamp | 32540543 | Nancy Zjaba |
| film-doves | 32502785 | Engin Akyurt |
| film-cross-sunset | 19413748 | K (@kelly) |

Each listing is at `https://www.pexels.com/video/<id>/`.
