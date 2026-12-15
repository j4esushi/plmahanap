import React, { useEffect, useState } from 'react';
import { Check, Info, Layers, MapPin, X } from 'lucide-react';
import { RequiredMark } from './form/FormParts.tsx';
import {
  LANDMARK_MAX,
  LANDMARK_MIN,
  OTHER_SPOT_CODE,
  PLM_BUILDINGS,
  findBuilding,
  findBuildingAtPin,
  getFloorOptions,
  hasExactPin,
} from '../shared/domain.ts';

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
  // building === OTHER_SPOT_CODE means the spot is not a listed building; a typed landmark describes it.
  const [building, setBuilding] = useState(initial.building);
  const [floor, setFloor] = useState(initial.floor || '');
  const [landmark, setLandmark] = useState(initial.landmark || '');
  const [pinX, setPinX] = useState(initial.pinX);
  const [pinY, setPinY] = useState(initial.pinY);

  useEffect(() => {
    if (!open) return;
    setBuilding(initial.building);
    setFloor(initial.floor || '');
    setLandmark(initial.landmark || '');
    setPinX(initial.pinX);
    setPinY(initial.pinY);
  }, [open, initial]);

  if (!open) return null;

  // "Other spot" is chosen by clicking the map, not from Quick Pin, so it never gets a made-up pin.
  const quickButtons = PLM_BUILDINGS.filter((b) => b.code !== OTHER_SPOT_CODE);
  const selected = building ? findBuilding(building) : null;
  const isOther = selected?.code === OTHER_SPOT_CODE;
  const showMarker = selected ? hasExactPin({ building: selected.code, pinX, pinY }) : false;
  const landmarkOk = !isOther || (landmark.trim().length >= LANDMARK_MIN && landmark.trim().length <= LANDMARK_MAX);
  const canConfirm = Boolean(selected) && landmarkOk;
  const buildingLabel = isOther ? 'Other spot on campus' : selected?.selectLabel ?? 'No location chosen';
  const floorOptions = selected ? getFloorOptions(selected) : [];
  const showFloor = floorOptions.length > 0;

  const combinedPreview = [buildingLabel, showFloor && floor ? floor : null, landmark.trim() || null]
    .filter(Boolean)
    .join(' • ');

  const pinTooltip = showFloor && floor ? `${buildingLabel} · ${floor}` : buildingLabel;

  const applyBuilding = (next: ReturnType<typeof findBuilding>) => {
    setBuilding(next?.code ?? '');
    // A floor only makes sense for the building it was chosen for.
    if (!next || next.code !== selected?.code) setFloor('');
  };

  const handleBuildingPick = (code: string) => {
    const next = findBuilding(code);
    if (!next) return;
    applyBuilding(next);
    setPinX(next.pinX);
    setPinY(next.pinY);
  };

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const xPct = Math.round(Math.max(1, Math.min(99, ((e.clientX - rect.left) / rect.width) * 100)) * 10) / 10;
    const yPct = Math.round(Math.max(1, Math.min(99, ((e.clientY - rect.top) / rect.height) * 100)) * 10) / 10;
    setPinX(xPct);
    setPinY(yPct);
    // Keep the location in sync with where the pin actually landed; anywhere that is not a listed
    // building becomes "Other spot on campus", described by a typed landmark.
    applyBuilding(findBuildingAtPin(xPct, yPct) ?? findBuilding(OTHER_SPOT_CODE));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim/60"
      role="dialog"
      aria-modal="true"
      aria-labelledby="map-modal-title"
    >
      <div className="bg-surface rounded-xl border border-outline-variant max-w-3xl w-full overflow-hidden max-h-[92vh] flex flex-col">
        <header className="px-6 py-4 border-b border-outline-variant flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="w-9 h-9 rounded-md bg-brand text-on-brand flex items-center justify-center shrink-0">
              <MapPin className="w-4 h-4 text-accent" />
            </span>
            <div>
              <h2 id="map-modal-title" className="font-headline text-headline-sm text-on-surface">
                Pinpoint PLM Campus Location
              </h2>
              <p className="font-body text-body-sm text-on-surface-muted">
                Click where it was on the PLM Intramuros map, or choose a building below.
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
              {showMarker && (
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
              )}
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
                  onClick={() => handleBuildingPick(b.code)}
                  aria-pressed={active}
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

          {isOther && (
            <p
              role="status"
              className="flex items-start gap-2 rounded-lg border border-outline-variant bg-accent-container/40 px-3 py-2 font-body text-body-sm text-on-surface"
            >
              <Info className="w-4 h-4 shrink-0 mt-0.5 text-primary" />
              <span>
                That spot is not a listed building, and that&apos;s fine. Type a landmark or what&apos;s nearby below
                (e.g., &ldquo;Parking area near the gazebo&rdquo;).
              </span>
            </p>
          )}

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
              {showFloor && (
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-on-surface-muted">Floor Level (optional)</span>
                  <select
                    value={floor}
                    onChange={(e) => setFloor(e.target.value)}
                    className="px-3 py-2 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                  >
                    <option value="">Not sure / not specified</option>
                    {floorOptions.map((fl) => (
                      <option key={fl} value={fl}>
                        {fl}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className={`flex flex-col gap-1 ${!showFloor ? 'sm:col-span-2' : ''}`}>
                <span className="font-label text-label-sm text-on-surface-muted">
                  {isOther ? (
                    <>
                      Landmark or what&apos;s nearby
                      <RequiredMark />
                    </>
                  ) : (
                    'Specific Room or Landmark (optional)'
                  )}
                </span>
                <input
                  id="map-landmark-input"
                  type="text"
                  value={landmark}
                  maxLength={LANDMARK_MAX}
                  required={isOther}
                  aria-invalid={isOther && landmark.length > 0 && !landmarkOk ? true : undefined}
                  aria-describedby={isOther ? 'map-landmark-hint' : undefined}
                  onChange={(e) => setLandmark(e.target.value)}
                  placeholder={isOther ? 'e.g., Parking area near the gazebo' : 'e.g., Near Room 304 / East Hallway'}
                  className="px-3 py-2 rounded bg-surface border border-outline-variant text-body-md text-on-surface focus:border-primary focus:ring-2 focus:ring-primary/20"
                />
                {isOther && !landmarkOk && (
                  <span id="map-landmark-hint" className="font-body text-body-sm text-danger">
                    Describe the spot in {LANDMARK_MIN}–{LANDMARK_MAX} characters to confirm this location.
                  </span>
                )}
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
            disabled={!canConfirm}
            onClick={() => {
              if (!selected || !canConfirm) return;
              onConfirm({
                building: selected.code,
                floor: showFloor && floor ? floor : null,
                landmark: landmark.trim(),
                pinX,
                pinY,
                isMultiStory: showFloor,
              });
            }}
            className="inline-flex items-center gap-2 px-5 py-2 rounded bg-primary text-on-primary hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed font-label text-label-lg"
          >
            <Check className="w-4 h-4" />
            <span>Confirm Pin Location</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
