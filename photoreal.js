/* Real photographed surroundings for the simulator, all from Poly Haven (CC0):
   the "Approaching Storm" HDRI by Andreas Mischok (sky, horizon, grass and lighting) and the
   "Asphalt 02" texture for the runway. The hand-built sky, hills, forest and clouds are switched off once these load,
   which also makes each frame much cheaper to draw. */
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { GroundedSkybox } from 'three/addons/objects/GroundedSkybox.js';

export const PR = { on: false, exp: .95, fog: .00002 };
export function goPhotoreal(THREE, o) {
  const { scene, renderer, sky, terrain, treeTiles, clouds, cloudPass, runwayMat, sun, hemi } = o;
  const small = innerWidth < 760 || /Mobi|Android/i.test(navigator.userAgent);
  const base = 'https://dl.polyhaven.org/file/ph-assets/';
  const hdr = new RGBELoader().loadAsync(base + 'HDRIs/hdr/' + (small ? '1k/approaching_storm_1k.hdr' : '2k/approaching_storm_2k.hdr'));
  const tl = new THREE.TextureLoader(); tl.crossOrigin = 'anonymous';
  const asph = tl.loadAsync(base + 'Textures/jpg/1k/asphalt_02/asphalt_02_diff_1k.jpg').catch(() => null);
  return Promise.all([hdr, asph]).then(([tex, a]) => {
    tex.mapping = THREE.EquirectangularReflectionMapping;
    const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromEquirectangular(tex).texture; pm.dispose();
    const sb = new GroundedSkybox(tex, 2.2, 5000); sb.position.y = 2.2 - .01; sb.material.fog = false; sb.renderOrder = -1; scene.add(sb);
    scene.background = null; if (sky) sky.visible = false;
    if (terrain) scene.remove(terrain);
    (treeTiles || []).forEach(t => t.all.forEach(m => scene.remove(m)));
    if (clouds) clouds.visible = false; if (cloudPass) cloudPass.enabled = false;
    if (a && runwayMat) { a.colorSpace = THREE.SRGBColorSpace; a.wrapS = a.wrapT = THREE.RepeatWrapping; a.anisotropy = 8;
      a.repeat.set(800, 11); runwayMat.map = a; runwayMat.color.set(0x9a9a9a); runwayMat.roughness = .85; runwayMat.needsUpdate = true; }
    if (sun) { sun.intensity = 2.2; sun.color.set(0xfff3e6); }
    if (hemi) hemi.intensity = .15;
    scene.fog.color.set(0xb7c2c8);
    renderer.shadowMap.needsUpdate = true;
    PR.on = true; return true;
  });
}
