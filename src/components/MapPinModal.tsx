import React, { useEffect, useState } from 'react';
import { Check, Layers, MapPin, X } from 'lucide-react';
import { FLOOR_LEVELS, PLM_BUILDINGS, getBuildingByCodeOrName } from '../shared/domain.ts';

export interface MapPinSelection {
  building: string;
  floor: string | null;
  landmark: string;
  pinX: number;
  pinY: number;
  isMultiStory: boolean;
}

interface MapPinModalProps {
  open: boolean;
  initial: MapPinSelection;
  onClose: () => void;
  onConfirm: (selection: MapPinSelection) => void;
}

export function MapPinModal({ open, initial, onClose, onConfirm }: MapPinModalProps) {
  const [building, setBuilding] = useState(initial.building);
  const [floor, setFloor] = useState(initial.floor || '3rd Floor');
  const [landmark, setLandmark] = useState(initial.landmark || 'Near Room 304 / East Hallway');
  const [pinX, setPinX] = useState(initial.pinX);
  const [pinY, setPinY] = useState(initial.pinY);
  const [isMultiStory, setIsMultiStory] = useState(initial.isMultiStory);

  useEffect(() => {
    if (!open) return;
    setBuilding(initial.building);
    setFloor(initial.floor || '3rd Floor');
    setLandmark(initial.landmark || 'Near Room 304 / East Hallway');
    setPinX(initial.pinX);
    setPinY(initial.pinY);
    setIsMultiStory(initial.isMultiStory);
  }, [open, initial]);

  if (!open) return null;

  const quickButtons = PLM_BUILDINGS;
  const buildingLabel = getBuildingByCodeOrName(building).selectLabel;

  const combinedPreview = isMultiStory
    ? `${buildingLabel} • ${floor} • ${landmark.trim() || 'Main Area'}`
    : `${buildingLabel} • ${landmark.trim() || 'Main Area'}`;

  const pinTooltip = isMultiStory ? `${buildingLabel} · ${floor}` : buildingLabel;

  const handleBuildingPick = (code: string, x: number, y: number, multi: boolean) => {
    setBuilding(code);
    setPinX(x);
    setPinY(y);
    setIsMultiStory(multi);
  };

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const xPct = Math.max(2, Math.min(98, Math.round(((e.clientX - rect.left) / rect.width) * 100)));
    const yPct = Math.max(4, Math.min(98, Math.round(((e.clientY - rect.top) / rect.height) * 100)));
    setPinX(xPct);
    setPinY(yPct);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(11, 25, 44, 0.55)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="map-modal-title"
    >
      <div className="bg-surface rounded-xl border border-outline-variant max-w-3xl w-full overflow-hidden max-h-[92vh] flex flex-col">
        <header className="px-6 py-4 border-b border-outline-variant flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="w-9 h-9 rounded-md bg-primary text-on-primary flex items-center justify-center shrink-0">
              <MapPin className="w-4 h-4 text-accent" />
            </span>
            <div>
              <h2 id="map-modal-title" className="font-headline text-headline-sm text-on-surface">
                Pinpoint PLM Campus Location
              </h2>
              <p className="font-body text-body-sm text-on-surface-muted">
                Click a building or drop a pin anywhere on the PLM Intramuros map.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-9 h-9 rounded-full hover:bg-surface-muted flex items-center justify-center text-on-surface-muted"
          >
            <X className="w-5 h-5" />
          </button>
        </header>

        <div className="p-5 sm:p-6 space-y-4 overflow-y-auto">
          <div className="flex justify-center rounded-xl border border-outline-variant overflow-hidden bg-surface-muted">
            <div
              onClick={handleStageClick}
              className="relative inline-block cursor-crosshair select-none"
            >
              <img
                src="/assets/aistudio/plm_campus_map_68568718.jpeg"
                alt="Pamantasan ng Lungsod ng Maynila Campus Map"
                className="max-h-[320px] w-auto max-w-full block pointer-events-none"
              />
              <div
                style={{ left: `${pinX}%`, top: `${pinY}%` }}
                className="absolute -translate-x-1/2 -translate-y-full pointer-events-none transition-all duration-state-change"
              >
                <div className="flex flex-col items-center">
                  <span className="mb-1 px-2.5 py-1 rounded bg-primary text-on-primary font-label text-label-sm whitespace-nowrap">
                    {pinTooltip}
                  </span>
                  <span className="w-8 h-8 rounded-full bg-accent border-2 border-primary text-on-accent flex items-center justify-center">
                    <MapPin className="w-4 h-4" />
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="font-label text-label-sm text-on-surface-muted mr-1">Quick Pin:</span>
            {quickButtons.map((b) => {
              const active = building === b.code;
              return (
                <button
                  key={b.code}
                  type="button"
                  onClick={() => handleBuildingPick(b.code, b.pinX, b.pinY, b.isMultiStory)}
                  className={
                    active
                      ? 'px-3 py-1 rounded-full bg-primary text-on-primary font-label text-label-sm'
                      : 'px-3 py-1 rounded-full bg-surface-muted hover:bg-primary-container text-on-surface font-label text-label-sm'
                  }
                >
                  {b.selectLabel}
                </button>
              );
            })}
          </div>

          <div className="rounded-lg border border-outline-variant bg-surface-muted/50 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span className="font-label text-label-md text-on-surface flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-primary" />
                <span>Floor &amp; Landmark Precision</span>
              </span>
              <span className="font-mono text-mono-sm px-2.5 py-0.5 rounded bg-surface border border-outline-variant text-primary self-start sm:self-auto">
                {combinedPreview}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {isMultiStory && (
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-on-surface-muted">Floor Level</span>
                  <select
                    value={floor}
                    onChange={(e) => setFloor(e.target.value)}
                    className="px-3 py-2 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                  >
                    {FLOOR_LEVELS.map((fl) => (
                      <option key={fl} value={fl}>
                        {fl}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className={`flex flex-col gap-1 ${!isMultiStory ? 'sm:col-span-2' : ''}`}>
                <span className="font-label text-label-sm text-on-surface-muted">Specific Room or Landmark</span>
                <input
                  type="text"
                  value={landmark}
                  onChange={(e) => setLandmark(e.target.value)}
                  placeholder="e.g., Near Room 304 / East Hallway"
                  className="px-3 py-2 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                />
              </label>
            </div>
          </div>
        </div>

        <footer className="px-6 py-4 bg-surface-muted/50 border-t border-outline-variant flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded border border-outline-variant bg-surface font-label text-label-lg text-on-surface hover:bg-surface-muted"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() =>
              onConfirm({
                building,
                floor: isMultiStory ? floor : null,
                landmark: landmark.trim() || 'Main Area',
                pinX,
                pinY,
                isMultiStory,
              })
            }
            className="inline-flex items-center gap-2 px-5 py-2 rounded bg-primary text-on-primary hover:bg-primary-hover font-label text-label-lg"
          >
            <Check className="w-4 h-4" />
            <span>Confirm Pin Location</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
