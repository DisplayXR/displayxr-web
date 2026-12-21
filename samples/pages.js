// The sample list the command bar navigates ("open the splat demo", "next demo", "home").
// Shared by every sample that installs @displayxr/inline3d/commands. Hrefs are relative to this
// file, so the list works from any sample folder and from the published site's sub-path.
//
// Order = the landing page's order, so "next demo" walks the site the way a visitor would.

const here = (path) => new URL(path, import.meta.url).href;

export const HOME = here('../');

export const PAGES = [
  { name: 'Earth', href: here('earth/'), words: 'globe planet world map earthview fly' },
  { name: 'hello cube', href: here('hello-cube/'), words: 'cube hello world first' },
  { name: 'glTF model', href: here('model/'), words: 'model gltf helmet mesh' },
  { name: 'Gaussian splat', href: here('splat/'), words: 'splat gaussian butterfly' },
  { name: 'orbit viewer', href: here('orbit-labels/'), words: 'orbit labels helmet depth helpers' },
  { name: 'Shopify product', href: here('shopify/'), words: 'shopify product boot shop' },
  { name: 'camera rig', href: here('camera-rig/'), words: 'camera rig' },
  { name: 'mixed 3D windows', href: here('windows/'), words: 'windows mixed photo video' },
  { name: 'media player', href: here('player/'), words: 'player video media' },
  { name: '3D picture wall', href: here('wall-3d/'), words: 'wall pictures photos gallery scroll' },
  { name: 'demo gallery', href: here('demo-gallery/'), words: 'demos logos gallery apps' },
  { name: 'Convert to 3D', href: here('lift/'), words: 'lift convert 2d to 3d photo' },
  { name: '3D camera', href: here('camera/'), words: 'camera selfie webcam' },
  { name: 'tracked hands', href: here('hands/'), words: 'hands tracking pinch' },
  { name: 'display modes', href: here('display-modes/'), words: 'display modes 2d 3d' },
  { name: '3D video call', href: here('call/'), words: 'call video chat' },
  { name: 'composition showcase', href: here('composition/'), words: 'composition overlap matrix' },
];
