// Visible sky for the day/night cycle: three.js Preetham sky (moves with the sun, like brc's SkyMaterial),
// with the real clouds of the Poly Haven photo laid over it (lit by the time of day) and stars at night.
import * as THREE from "three";
import { Sky } from "three/examples/jsm/objects/Sky.js";

const EXTRA_UNIFORMS = /* glsl */`
uniform sampler2D cloudMap;
uniform float cloudAmount;
uniform mat3 cloudRot;
uniform vec3 cloudLight;
uniform float skyExposure;
uniform float night;
`;

const COMPOSE = /* glsl */`
retColor *= skyExposure;
// night: deep blue gradient + stars
float hz = max( direction.y, 0.0 );
vec3 nightSky = mix( vec3( 0.010, 0.016, 0.032 ), vec3( 0.0015, 0.003, 0.009 ), sqrt( hz ) );
vec3 cell = floor( direction * 900.0 );
float star = step( 0.9990, fract( sin( dot( cell, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 ) );
nightSky += star * 0.35 * smoothstep( 0.03, 0.25, hz );
retColor = mix( retColor, nightSky, night );
// clouds: low-saturation, bright pixels of the photo, re-lit for the time of day
vec3 cd = cloudRot * direction;
vec2 cuv = vec2( atan( cd.z, cd.x ) * 0.15915494 + 0.5, asin( clamp( cd.y, -1.0, 1.0 ) ) * 0.31830989 + 0.5 );
vec3 ph = texture2D( cloudMap, cuv ).rgb;
float mx = max( ph.r, max( ph.g, ph.b ) ), mn = min( ph.r, min( ph.g, ph.b ) );
float sat = ( mx - mn ) / max( mx, 1e-4 );
// bright, grey-white pixels are cloud; the photo's horizon haze is faded out
float mask = ( 1.0 - smoothstep( 0.06, 0.40, sat ) ) * smoothstep( 0.18, 0.55, mx ) * smoothstep( 0.03, 0.14, direction.y ) * cloudAmount;
float lum = dot( ph, vec3( 0.2126, 0.7152, 0.0722 ) );
retColor = mix( retColor, lum * 1.7 * cloudLight, mask );
gl_FragColor = vec4( retColor, 1.0 );
`;

export class SkyDome {
  readonly mesh: Sky;
  readonly uniforms: Record<string, THREE.IUniform>;

  constructor() {
    this.mesh = new Sky();
    const m = this.mesh.material as THREE.ShaderMaterial;
    m.uniforms.cloudMap = { value: null };
    m.uniforms.cloudAmount = { value: 0 };
    m.uniforms.cloudRot = { value: new THREE.Matrix3() };
    m.uniforms.cloudLight = { value: new THREE.Vector3(1, 1, 1) };
    m.uniforms.skyExposure = { value: 1 };
    m.uniforms.night = { value: 0 };
    const target = "gl_FragColor = vec4( retColor, 1.0 );";
    if (!m.fragmentShader.includes(target)) throw new Error("three Sky shader changed; update sky.ts");
    m.fragmentShader = EXTRA_UNIFORMS + m.fragmentShader.replace(target, COMPOSE);
    m.uniforms.mieCoefficient.value = 0.005;
    m.uniforms.mieDirectionalG.value = 0.8;
    this.mesh.scale.setScalar(3000);
    this.mesh.frustumCulled = false;
    this.mesh.name = "sky";
    this.uniforms = m.uniforms;
  }

  setClouds(t: THREE.Texture) {
    this.uniforms.cloudMap.value = t;
    this.uniforms.cloudAmount.value = 1;
  }
}
