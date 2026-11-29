import * as THREE from "three";
import { VIEW_H, VIEW_W, PX_PER_METER } from "../constants";
import type { Run } from "../engine";
import type { HudOpts } from "../render/hud";
import { drawHud } from "../render/hud";
import { disposeTextures, facadeTexture, roofTexture } from "./textures";

type MovingMesh = { mesh: THREE.Mesh; source: { x: number; y: number; w: number; h: number; dead?: boolean; taken?: boolean; style?: number; kind?: string; vy?: number } };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const px = (v: number) => v / PX_PER_METER;

/**
 * First-person Three.js view for the original runner simulation.
 * The simulation, collision rules, levels, collectibles and Input class remain authoritative.
 */
export class FirstPersonRenderer {
  private glCanvas = document.createElement("canvas");
  private hudCanvas = document.createElement("canvas");
  private hud: CanvasRenderingContext2D;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(76, 16 / 9, 0.08, 140);
  private worldGroup = new THREE.Group();
  private platformMeshes: MovingMesh[] = [];
  private obstacleMeshes: MovingMesh[] = [];
  private collectibleMeshes: MovingMesh[] = [];
  private city: THREE.Group | null = null;
  private cityMaterials: THREE.Material[] = [];
  private runRef: Run | null = null;
  private width = VIEW_W;
  private height = VIEW_H;
  private visible = false;
  private lastWorld = -1;
  private floorMaterial!: THREE.MeshStandardMaterial;
  private obstacleMaterial!: THREE.MeshStandardMaterial;
  private accentMaterial!: THREE.MeshStandardMaterial;
  private fishMaterial!: THREE.MeshStandardMaterial;
  private goldMaterial!: THREE.MeshStandardMaterial;
  private light!: THREE.DirectionalLight;

  constructor(private frame: HTMLElement) {
    const gl = new THREE.WebGLRenderer({ canvas: this.glCanvas, antialias: true, alpha: false, powerPreference: "high-performance" });
    this.renderer = gl;
    gl.outputColorSpace = THREE.SRGBColorSpace;
    gl.toneMapping = THREE.ACESFilmicToneMapping;
    gl.toneMappingExposure = 1.12;
    this.hud = this.hudCanvas.getContext("2d", { alpha: true })!;
    if (!this.hud) throw new Error("2D HUD canvas unavailable");
    this.glCanvas.className = "first-person-scene";
    this.hudCanvas.className = "first-person-hud";
    for (const [canvas, z] of [[this.glCanvas, "1"], [this.hudCanvas, "2"]] as const) {
      canvas.style.position = "absolute";
      canvas.style.inset = "0";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      canvas.style.display = "none";
      canvas.style.pointerEvents = "none";
      canvas.style.zIndex = z;
      frame.appendChild(canvas);
    }
    this.frame.style.position = "relative";
    this.frame.style.overflow = "hidden";
    this.scene.add(new THREE.HemisphereLight(0xeaf4ff, 0x6a4c3b, 1.65));
    this.light = new THREE.DirectionalLight(0xffffff, 2.1);
    this.light.position.set(-5, 12, 7);
    this.scene.add(this.light);
    this.scene.add(this.worldGroup);
  }

  setVisible(on: boolean) {
    this.visible = on;
    this.glCanvas.style.display = on ? "block" : "none";
    this.hudCanvas.style.display = on ? "block" : "none";
  }

  resize(cssW: number, cssH: number) {
    this.width = Math.max(1, cssW);
    this.height = Math.max(1, cssH);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.hudCanvas.width = Math.round(this.width * dpr);
    this.hudCanvas.height = Math.round(this.height * dpr);
    this.hud.setTransform(this.hudCanvas.width / VIEW_W, 0, 0, this.hudCanvas.height / VIEW_H, 0, 0);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
  }

  private clearLevel() {
    this.worldGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
    });
    this.worldGroup.clear();
    this.platformMeshes = [];
    this.obstacleMeshes = [];
    this.collectibleMeshes = [];
    this.city = null;
    for (const material of this.cityMaterials) material.dispose();
    this.cityMaterials = [];
    this.floorMaterial?.dispose();
    this.obstacleMaterial?.dispose();
    this.accentMaterial?.dispose();
    this.fishMaterial?.dispose();
    this.goldMaterial?.dispose();
  }

  private buildLevel(run: Run) {
    this.clearLevel();
    const w = run.world;
    this.scene.background = new THREE.Color(w.sky[0]);
    this.scene.fog = new THREE.Fog(new THREE.Color(w.sky[1]), 28, 105);
    this.floorMaterial = new THREE.MeshStandardMaterial({ map: roofTexture(w), color: 0xffffff, roughness: w.weather === "rain" ? 0.38 : 0.88 });
    this.obstacleMaterial = new THREE.MeshStandardMaterial({ color: w.bodyDark, roughness: 0.78 });
    this.accentMaterial = new THREE.MeshStandardMaterial({ color: w.accent, roughness: 0.48, metalness: 0.12 });
    this.fishMaterial = new THREE.MeshStandardMaterial({ color: "#ffcf45", metalness: 0.72, roughness: 0.22, emissive: "#6a3a00", emissiveIntensity: 0.25 });
    this.goldMaterial = new THREE.MeshStandardMaterial({ color: "#ffe17a", metalness: 0.85, roughness: 0.16, emissive: "#ad6810", emissiveIntensity: 0.32 });

    for (const p of run.layout.platforms) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.34, Math.max(0.12, px(p.w))), p.kind === "awning" ? this.accentMaterial : this.floorMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.worldGroup.add(mesh);
      this.platformMeshes.push({ mesh, source: p });
    }
    for (const o of run.layout.obstacles) {
      const g = new THREE.Group();
      const mat = o.kind === "antenna" || o.kind === "icicle" ? this.accentMaterial : this.obstacleMaterial;
      let geometry: THREE.BufferGeometry;
      if (o.kind === "icicle") geometry = new THREE.ConeGeometry(0.52, Math.max(0.8, px(o.h)), 6);
      else if (o.kind === "pigeon" || o.kind === "seagull") geometry = new THREE.SphereGeometry(0.38, 10, 8);
      else if (o.kind === "puddle" || o.kind === "ice" || o.kind === "wind" || o.kind === "gust") geometry = new THREE.CylinderGeometry(0.9, 1.05, 0.06, 16);
      else geometry = new THREE.BoxGeometry(o.kind === "laundry" || o.kind === "sign" ? 3.8 : 2.2, Math.max(0.35, px(o.h)), Math.max(0.35, px(o.w)));
      const mesh = new THREE.Mesh(geometry, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      g.add(mesh);
      if (o.kind === "pigeon" || o.kind === "seagull") {
        const wing = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.08, 0.32), this.accentMaterial);
        wing.position.y = 0.08;
        g.add(wing);
      }
      this.worldGroup.add(g);
      this.obstacleMeshes.push({ mesh: g as unknown as THREE.Mesh, source: o });
    }
    for (const c of run.layout.collectibles) {
      let geometry: THREE.BufferGeometry;
      let material: THREE.Material;
      if (c.kind === "star") {
        geometry = new THREE.OctahedronGeometry(0.38, 0);
        material = this.goldMaterial;
      } else if (c.kind === "gold") {
        geometry = new THREE.TorusGeometry(0.34, 0.12, 8, 18);
        material = this.goldMaterial;
      } else if (c.kind === "fish") {
        geometry = new THREE.TorusGeometry(0.3, 0.1, 8, 16);
        material = this.fishMaterial;
      } else {
        geometry = new THREE.IcosahedronGeometry(0.34, 1);
        material = this.accentMaterial;
      }
      const mesh = new THREE.Mesh(geometry, material);
      this.worldGroup.add(mesh);
      this.collectibleMeshes.push({ mesh, source: c });
    }
    this.city = new THREE.Group();
    for (let i = 0; i < 22; i++) {
      for (const side of [-1, 1]) {
        const style = (i + (side > 0 ? 2 : 0)) % w.bodies.length;
        const h = 5 + ((i * 7 + style * 3) % 9);
        const material = new THREE.MeshStandardMaterial({ map: facadeTexture(w, style), roughness: 0.92 });
        this.cityMaterials.push(material);
        const b = new THREE.Mesh(new THREE.BoxGeometry(4.8, h, 11.5), material);
        b.position.set(side * 7.6, h / 2 - 1.1, -i * 12);
        b.castShadow = true;
        this.city.add(b);
      }
    }
    this.worldGroup.add(this.city);
    this.runRef = run;
    this.lastWorld = w.id;
  }

  draw(run: Run, alpha: number, opts: HudOpts) {
    if (!this.visible) return;
    if (this.runRef !== run || this.lastWorld !== run.world.id) this.buildLevel(run);
    const p = run.player;
    const playerX = p.prevX + (p.x - p.prevX) * alpha;
    const playerY = p.prevY + (p.y - p.prevY) * alpha;
    const feet = playerY + p.h;
    const bob = p.grounded ? Math.sin(run.time * 13) * 0.025 : 0;
    this.camera.position.set(0, 1.38 + bob + clamp(-p.vy / 9000, -0.08, 0.08), 0.25);
    this.camera.rotation.set(-0.045 + clamp(p.vy / 18000, -0.06, 0.06), 0, 0);
    const shake = run.cam.trauma > 0 ? run.cam.trauma * 0.025 : 0;
    this.camera.position.x = Math.sin(run.time * 57) * shake;
    this.camera.lookAt(this.camera.position.x, 1.28, -18);
    this.light.position.set(-5 + Math.sin(run.time * 0.2) * 2, 12, 7);

    for (const item of this.platformMeshes) {
      const s = item.source as Run["layout"]["platforms"][number];
      item.mesh.position.set(0, (feet - (s.y + s.h / 2)) / PX_PER_METER - 0.17, -((s.x + s.w / 2) - playerX) / PX_PER_METER);
      item.mesh.visible = !s.dead && Math.abs(s.x - playerX) < 4200;
      if (s.kind === "crumble" && s.crumbleState === 2) item.mesh.visible = false;
    }
    for (const item of this.obstacleMeshes) {
      const s = item.source as Run["layout"]["obstacles"][number];
      const g = item.mesh as unknown as THREE.Group;
      const z = -((s.x + s.w / 2) - playerX) / PX_PER_METER;
      const y = (feet - (s.y + s.h / 2)) / PX_PER_METER;
      g.position.set(0, y, z);
      g.visible = !s.dead && Math.abs(s.x - playerX) < 4200;
      if (s.kind === "pigeon" || s.kind === "seagull") g.position.y += Math.sin(run.time * 8 + s.id) * 0.12;
      if (s.kind === "puddle" || s.kind === "ice" || s.kind === "wind" || s.kind === "gust") g.position.y = (feet - s.y) / PX_PER_METER - 0.04;
    }
    for (const item of this.collectibleMeshes) {
      const s = item.source as Run["layout"]["collectibles"][number];
      item.mesh.position.set(0, (feet - s.y) / PX_PER_METER + Math.sin(run.time * 4 + s.phase) * 0.1, -((s.x - playerX) / PX_PER_METER));
      item.mesh.rotation.set(0, run.time * 1.8 + s.phase, Math.sin(run.time * 2 + s.phase) * 0.12);
      item.mesh.visible = !s.taken && Math.abs(s.x - playerX) < 4200;
    }
    if (this.city) {
      const offset = (playerX / PX_PER_METER) % 12;
      this.city.children.forEach((b, i) => {
        const sign = i % 2 === 0 ? -1 : 1;
        b.position.z = -Math.floor(i / 2) * 12 - offset;
        b.position.x = sign * 7.6;
      });
    }
    this.renderer.render(this.scene, this.camera);

    this.hud.setTransform(this.hudCanvas.width / VIEW_W, 0, 0, this.hudCanvas.height / VIEW_H, 0, 0);
    this.hud.clearRect(0, 0, VIEW_W, VIEW_H);
    drawHud(this.hud, run, opts);
    if (opts.touch) {
      this.hud.save();
      this.hud.fillStyle = "rgba(255,255,255,0.15)";
      this.hud.beginPath(); this.hud.arc(120, VIEW_H - 88, 42, 0, Math.PI * 2); this.hud.fill();
      this.hud.beginPath(); this.hud.arc(VIEW_W - 120, VIEW_H - 88, 42, 0, Math.PI * 2); this.hud.fill();
      this.hud.fillStyle = "#ffffff";
      this.hud.font = "700 15px system-ui";
      this.hud.textAlign = "center";
      this.hud.fillText("SLIDE", 120, VIEW_H - 83);
      this.hud.fillText("JUMP", VIEW_W - 120, VIEW_H - 83);
      this.hud.restore();
    }
  }

  /** Draw the same transition veil above the 3D scene and HUD. */
  fadeOverlay(alpha: number) {
    const e = alpha * alpha * (3 - 2 * alpha);
    this.hud.save();
    this.hud.fillStyle = `rgba(20,14,40,${e})`;
    this.hud.fillRect(0, 0, VIEW_W, VIEW_H);
    this.hud.restore();
  }

  destroy() {
    this.setVisible(false);
    this.clearLevel();
    this.renderer.dispose();
    disposeTextures();
    this.glCanvas.remove();
    this.hudCanvas.remove();
  }
}
