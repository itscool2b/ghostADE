import { type PointerEvent, useRef, useState } from "react";
import { Modal } from "../chat/Modal";

type Point = { x: number; y: number };
const coord = (e: PointerEvent<HTMLDivElement>): Point => {
  const box = e.currentTarget.getBoundingClientRect();
  const part = (v: number) => Math.max(0, Math.min(1, v));
  return {
    x: part((e.clientX - box.left) / box.width),
    y: part((e.clientY - box.top) / box.height),
  };
};

export function ScreenCrop({
  source,
  apply,
  close,
}: {
  source: string;
  apply: (data: string) => void;
  close: () => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  const [drag, set] = useState<{ start: Point; end: Point } | null>(null);
  const area = drag
    ? {
        x: Math.min(drag.start.x, drag.end.x),
        y: Math.min(drag.start.y, drag.end.y),
        width: Math.abs(drag.start.x - drag.end.x),
        height: Math.abs(drag.start.y - drag.end.y),
      }
    : null;
  const crop = () => {
    const shown = image.current;
    if (!shown || !area) return;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(area.width * shown.naturalWidth));
    canvas.height = Math.max(1, Math.round(area.height * shown.naturalHeight));
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(
      shown,
      Math.round(area.x * shown.naturalWidth),
      Math.round(area.y * shown.naturalHeight),
      canvas.width,
      canvas.height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    apply(canvas.toDataURL("image/png"));
    close();
  };
  return (
    <Modal title="Crop screen" onClose={close}>
      <p className="ui-muted">Drag over what you want to keep.</p>
      <div
        className="quick-crop"
        onPointerDown={(event) => {
          const point = coord(event);
          event.currentTarget.setPointerCapture(event.pointerId);
          set({ start: point, end: point });
        }}
        onPointerMove={(event) => {
          if (drag && event.currentTarget.hasPointerCapture(event.pointerId))
            set({ ...drag, end: coord(event) });
        }}
        onPointerUp={(event) => {
          if (drag) set({ ...drag, end: coord(event) });
        }}
      >
        <img ref={image} src={source} alt="Captured screen" draggable={false} />
        {area ? (
          <span
            style={{
              left: `${area.x * 100}%`,
              top: `${area.y * 100}%`,
              width: `${area.width * 100}%`,
              height: `${area.height * 100}%`,
            }}
          />
        ) : null}
      </div>
      <div className="g-dialog-actions">
        <button type="button" className="g-button" onClick={close}>
          Keep original
        </button>
        <button
          type="button"
          className="g-button g-button-primary"
          disabled={!area?.width || !area.height}
          onClick={crop}
        >
          Crop
        </button>
      </div>
    </Modal>
  );
}
