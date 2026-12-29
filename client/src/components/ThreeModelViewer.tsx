import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls, Stage } from "@react-three/drei";
import { useRef, Suspense, useState, useEffect, type ComponentRef } from "react";
import * as THREE from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { Play, Pause, ZoomIn, ZoomOut, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Gauge, Maximize, Hand } from "lucide-react";

type ZoomAction = { dir: "in" | "out"; seq: number } | null;

interface SceneContentProps {
  geometry: THREE.BufferGeometry | null;
  url: string;
  modelRadius: number;
  rotationOffset: { x: number; y: number };
  isRotating: boolean;
  speed: number;
  panMode: boolean;
  zoomAction: ZoomAction;
}

function SceneContent({
  geometry,
  url,
  modelRadius,
  rotationOffset,
  isRotating,
  speed,
  panMode,
  zoomAction,
}: SceneContentProps) {
  const { camera, invalidate } = useThree();
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);

  const minDistance = Math.max(modelRadius * 0.5, 0.5);
  const maxDistance = Math.max(modelRadius * 10, 50);

  // Reset controls target and request a fresh frame when model changes
  useEffect(() => {
    const controls = controlsRef.current;
    if (controls) {
      controls.target.set(0, 0, 0);
      controls.update();
    }
    invalidate();
  }, [url, geometry, invalidate]);

  // Trigger a redraw when manual rotation or pan mode changes in demand mode
  useEffect(() => {
    invalidate();
  }, [rotationOffset, panMode, invalidate]);

  // Zoom cleanly along the current view direction (camera -> target)
  useEffect(() => {
    if (!zoomAction) return;
    const controls = controlsRef.current;
    if (!controls) return;

    const factor = zoomAction.dir === "in" ? 0.8 : 1.25;
    const target = controls.target;
    const offset = camera.position.clone().sub(target);
    const currentDist = offset.length();
    if (currentDist === 0) return;

    const nextDist = THREE.MathUtils.clamp(
      currentDist * factor,
      minDistance,
      maxDistance
    );
    offset.setLength(nextDist);
    camera.position.copy(target).add(offset);
    controls.update();
    invalidate();
  }, [zoomAction, camera, minDistance, maxDistance, invalidate]);

  return (
    <>
      {geometry && (
        <Stage key={url} environment="city" intensity={0.8} shadows={false} adjustCamera>
          <mesh
            geometry={geometry}
            dispose={null}
            rotation={[rotationOffset.x, rotationOffset.y, 0]}
          >
            <meshStandardMaterial
              color="#a8b2c1"
              metalness={0.8}
              roughness={0.3}
              envMapIntensity={1.5}
            />
          </mesh>
        </Stage>
      )}

      <OrbitControls
        ref={controlsRef}
        enableZoom={true}
        enablePan={true}
        minDistance={minDistance}
        maxDistance={maxDistance}
        autoRotate={isRotating}
        autoRotateSpeed={speed}
        mouseButtons={{
          LEFT: panMode ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE,
          MIDDLE: THREE.MOUSE.DOLLY,
          RIGHT: panMode ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN,
        }}
        makeDefault
      />
    </>
  );
}

export default function ThreeModelViewer({ modelUrl }: { modelUrl?: string }) {
  const url = modelUrl || `${import.meta.env.BASE_URL}introduction_model/intro.STL`;
  const containerRef = useRef<HTMLDivElement>(null);

  // Models stationary by default
  const [isRotating, setIsRotating] = useState(false);
  const [speed, setSpeed] = useState(1.5);
  const [panMode, setPanMode] = useState(false);
  const [manualRotation, setManualRotation] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [zoomAction, setZoomAction] = useState<ZoomAction>(null);

  const [geometry, setGeometry] = useState<THREE.BufferGeometry | null>(null);
  const [modelRadius, setModelRadius] = useState<number>(50);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadingPhase, setLoadingPhase] = useState<"downloading" | "parsing">("downloading");
  const [progress, setProgress] = useState<{ percent: number | null; loadedMB: number }>({
    percent: 0,
    loadedMB: 0,
  });
  const [loadError, setLoadError] = useState<string | null>(null);

  // Reset manual rotation, zoom action, and load STL with progress + proper GPU disposal
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    let createdGeometry: THREE.BufferGeometry | null = null;

    setManualRotation({ x: 0, y: 0 });
    setZoomAction(null);
    setGeometry(null);
    setModelRadius(50);
    setLoadError(null);
    setIsLoading(true);
    setLoadingPhase("downloading");
    setProgress({ percent: 0, loadedMB: 0 });

    const loadModel = async () => {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`Failed to fetch model (${response.status})`);
        }

        const contentType = response.headers.get("content-type");
        if (contentType && contentType.includes("text/html")) {
          throw new Error("Received HTML instead of STL model");
        }

        const reader = response.body?.getReader();
        let buffer: ArrayBuffer;

        if (reader) {
          const contentLengthHeader = response.headers.get("content-length");
          const total = contentLengthHeader ? parseInt(contentLengthHeader, 10) : 0;
          const chunks: Uint8Array[] = [];
          let received = 0;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (cancelled) return;
            if (value) {
              chunks.push(value);
              received += value.byteLength;
              const loadedMB = received / (1024 * 1024);
              if (total > 0 && Number.isFinite(total) && received <= total) {
                setProgress({
                  percent: Math.min(Math.round((received / total) * 100), 99),
                  loadedMB,
                });
              } else {
                setProgress({
                  percent: null,
                  loadedMB,
                });
              }
            }
          }

          const combined = new Uint8Array(received);
          let offset = 0;
          for (const chunk of chunks) {
            combined.set(chunk, offset);
            offset += chunk.byteLength;
          }
          buffer = combined.buffer as ArrayBuffer;
        } else {
          buffer = await response.arrayBuffer();
        }

        if (cancelled) return;

        setLoadingPhase("parsing");
        setProgress((prev) => ({ ...prev, percent: 100 }));
        // Yield a frame so the browser can paint "Parsing 3D Model..." before synchronous STL parsing
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 0);
        });
        if (cancelled) return;

        const loader = new STLLoader();
        const parsed = loader.parse(buffer);
        parsed.computeBoundingBox();
        parsed.center();
        parsed.computeBoundingSphere();
        if (!parsed.attributes.normal) {
          parsed.computeVertexNormals();
        }

        if (cancelled) {
          parsed.dispose();
          return;
        }

        createdGeometry = parsed;
        const radius =
          parsed.boundingSphere && parsed.boundingSphere.radius > 0
            ? parsed.boundingSphere.radius
            : 50;

        setModelRadius(radius);
        setGeometry(parsed);
        setIsLoading(false);
      } catch (err: unknown) {
        if (cancelled || (err instanceof Error && err.name === "AbortError")) {
          return;
        }
        console.error("Error loading 3D model:", err);
        setLoadError(err instanceof Error ? err.message : "Failed to load 3D model");
        setIsLoading(false);
      }
    };

    loadModel();

    return () => {
      cancelled = true;
      controller.abort();
      if (createdGeometry) {
        createdGeometry.dispose();
      }
    };
  }, [url]);

  const handleZoomIn = () => {
    setZoomAction((prev) => ({ dir: "in", seq: (prev?.seq ?? 0) + 1 }));
  };

  const handleZoomOut = () => {
    setZoomAction((prev) => ({ dir: "out", seq: (prev?.seq ?? 0) + 1 }));
  };

  const handleFullscreen = () => {
    try {
      if (!document.fullscreenElement) {
        containerRef.current?.requestFullscreen?.().catch((err: unknown) => {
          console.error(
            "Error attempting to enable fullscreen:",
            err instanceof Error ? err.message : String(err)
          );
        });
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    } catch {
      // Fullscreen API unsupported or blocked
    }
  };

  const rotateManual = (axis: 'x' | 'y', amount: number) => {
    setIsRotating(false);
    setManualRotation(prev => ({ ...prev, [axis]: prev[axis] + amount }));
  };

  return (
    <div ref={containerRef} className="w-full h-full bg-gradient-to-br from-background to-card rounded-lg overflow-hidden relative group" style={{ touchAction: 'none' }}>
      <div className="absolute top-4 left-4 z-10 bg-background/80 backdrop-blur-md px-3 py-1 rounded-full border border-border/50 text-xs font-semibold text-foreground/80 pointer-events-none shadow-sm">
        Interactive WebGL
      </div>

      {/* Loading Progress Overlay */}
      {isLoading && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-background/70 backdrop-blur-sm pointer-events-none">
          <div className="animate-spin rounded-full h-9 w-9 border-2 border-[#DC2626]/25 border-t-[#DC2626]" />
          <p className="text-sm font-medium text-foreground/80">
            {loadingPhase === "parsing"
              ? "Parsing 3D Model..."
              : progress.percent !== null
                ? `Loading 3D Model... ${progress.percent}%`
                : progress.loadedMB > 0
                  ? `Loading 3D Model... ${progress.loadedMB.toFixed(1)} MB`
                  : "Loading 3D Model..."}
          </p>
          {progress.percent !== null && loadingPhase === "downloading" && (
            <div className="w-48 h-1.5 rounded-full bg-foreground/10 overflow-hidden">
              <div
                className="h-full bg-[#DC2626] transition-all duration-150 ease-out"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          )}
        </div>
      )}

      {/* Load Error Overlay */}
      {!isLoading && loadError && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-background/80 backdrop-blur-sm p-6 text-center">
          <p className="text-sm font-semibold text-foreground/80">
            Unable to load 3D model
          </p>
          <p className="text-xs text-foreground/60 max-w-xs">{loadError}</p>
        </div>
      )}

      {/* Control Overlay - Always visible so user knows controls exist */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 flex items-center gap-2 bg-background/80 backdrop-blur-md p-2 rounded-xl border border-border/50 shadow-lg">
        
        {/* Play / Pause */}
        <button 
          onClick={() => setIsRotating(!isRotating)}
          className={`p-2 rounded-lg transition-colors tooltip ${isRotating ? 'bg-[#DC2626]/20 text-[#DC2626]' : 'hover:bg-foreground/10 text-foreground/70'}`}
          title={isRotating ? "Pause Auto-Rotation" : "Play Auto-Rotation"}
        >
          {isRotating ? <Pause size={18} /> : <Play size={18} />}
        </button>

        {/* Speed Control */}
        <button 
          onClick={() => setSpeed(s => s === 1.5 ? 0.5 : 1.5)}
          className={`p-2 rounded-lg transition-colors tooltip ${speed === 0.5 ? 'bg-[#DC2626]/20 text-[#DC2626]' : 'hover:bg-foreground/10 text-foreground/70'}`}
          title="Toggle Slow Motion"
        >
          <Gauge size={18} />
        </button>

        <div className="w-px h-6 bg-border/50 mx-1" />

        {/* Pan Mode */}
        <button 
          onClick={() => setPanMode(!panMode)}
          className={`p-2 rounded-lg transition-colors tooltip ${panMode ? 'bg-[#DC2626]/20 text-[#DC2626]' : 'hover:bg-foreground/10 text-foreground/70'}`}
          title={panMode ? "Pan Mode Active (Left Click)" : "Enable Pan Mode"}
        >
          <Hand size={18} />
        </button>

        {/* Zoom Controls */}
        <button onClick={handleZoomOut} className="p-2 hover:bg-foreground/10 text-foreground/70 rounded-lg transition-colors" title="Zoom Out">
          <ZoomOut size={18} />
        </button>
        <button onClick={handleZoomIn} className="p-2 hover:bg-foreground/10 text-foreground/70 rounded-lg transition-colors" title="Zoom In">
          <ZoomIn size={18} />
        </button>

        <div className="w-px h-6 bg-border/50 mx-1" />

        {/* Directional Pad */}
        <div className="flex items-center gap-1">
          <button onClick={() => rotateManual('x', -0.2)} className="p-1 hover:bg-foreground/10 text-foreground/70 rounded-lg transition-colors" title="Rotate Up"><ArrowUp size={16} /></button>
          <button onClick={() => rotateManual('y', -0.2)} className="p-1 hover:bg-foreground/10 text-foreground/70 rounded-lg transition-colors" title="Rotate Left"><ArrowLeft size={16} /></button>
          <button onClick={() => rotateManual('y', 0.2)} className="p-1 hover:bg-foreground/10 text-foreground/70 rounded-lg transition-colors" title="Rotate Right"><ArrowRight size={16} /></button>
          <button onClick={() => rotateManual('x', 0.2)} className="p-1 hover:bg-foreground/10 text-foreground/70 rounded-lg transition-colors" title="Rotate Down"><ArrowDown size={16} /></button>
        </div>

        <div className="w-px h-6 bg-border/50 mx-1" />

        {/* Fullscreen */}
        <button onClick={handleFullscreen} className="p-2 hover:bg-foreground/10 text-foreground/70 rounded-lg transition-colors" title="Fullscreen">
          <Maximize size={18} />
        </button>

      </div>

      <Canvas
        frameloop={isRotating ? "always" : "demand"}
        dpr={[1, 1.5]}
        performance={{ min: 0.5 }}
        gl={{ antialias: true, powerPreference: "high-performance" }}
        camera={{ position: [0, 0, 100], fov: 45 }}
      >
        <color attach="background" args={["transparent"]} />

        <Suspense fallback={null}>
          <SceneContent
            geometry={geometry}
            url={url}
            modelRadius={modelRadius}
            rotationOffset={manualRotation}
            isRotating={isRotating}
            speed={speed}
            panMode={panMode}
            zoomAction={zoomAction}
          />
        </Suspense>
      </Canvas>
    </div>
  );
}
