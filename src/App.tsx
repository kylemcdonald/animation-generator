import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GoogleGenAI, Modality, type Part } from '@google/genai';
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import {
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  getFirstEncodableVideoCodec,
} from 'mediabunny';
import {
  Download,
  Film,
  ImageUp,
  KeyRound,
  Loader2,
  Pause,
  Play,
  SlidersHorizontal,
  Trash2,
  UploadCloud,
  WandSparkles,
} from 'lucide-react';

const MODEL_ID = 'gemini-3-pro-image-preview';
const PNG_METADATA_KEY = 'AnimationGenerator';
const N_VALUES = [2, 3, 4, 5, 6, 7, 8] as const;
const RESOLUTION_VALUES = ['1K', '2K', '4K'] as const;

type GridSize = (typeof N_VALUES)[number];
type OutputResolution = (typeof RESOLUTION_VALUES)[number];
type AnimationExportFormat = 'mp4' | 'gif';
type ExportFormat = AnimationExportFormat | 'sheet';

type Frame = {
  index: number;
  url: string;
  width: number;
  height: number;
};

type GeneratedImage = {
  data: string;
  mimeType: string;
};

type ContactSheetMetadata = {
  app: 'animation-generator';
  version: 1;
  model: string;
  prompt: string;
  gridSize: GridSize;
  resolution: OutputResolution;
  framerate: number;
  marginCrop: number;
  createdAt: string;
};

function App() {
  const [apiKey, setApiKey] = useState(() => localStorage.getItem('gemini-api-key') ?? '');
  const [prompt, setPrompt] = useState(
    'A looping character animation with a clear beginning, middle, and end, consistent lighting, and smooth motion.',
  );
  const [referenceFile, setReferenceFile] = useState<File | null>(null);
  const [referenceUrl, setReferenceUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [gridSize, setGridSize] = useState<GridSize>(5);
  const [resolution, setResolution] = useState<OutputResolution>('2K');
  const [framerate, setFramerate] = useState(12);
  const [margin, setMargin] = useState(0);
  const [sheetBlob, setSheetBlob] = useState<Blob | null>(null);
  const [sheetUrl, setSheetUrl] = useState<string | null>(null);
  const [sheetMetadata, setSheetMetadata] = useState<ContactSheetMetadata | null>(null);
  const [frames, setFrames] = useState<Frame[]>([]);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isSlicing, setIsSlicing] = useState(false);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [exportProgress, setExportProgress] = useState('');
  const [status, setStatus] = useState('Idle');
  const [modelNotes, setModelNotes] = useState('');
  const [error, setError] = useState('');

  const frameUrlsRef = useRef<string[]>([]);
  const sheetUrlRef = useRef<string | null>(null);
  const sheetUploadInputRef = useRef<HTMLInputElement | null>(null);
  const totalFrames = useMemo(() => gridSize * gridSize, [gridSize]);
  const cropStyle = useMemo(
    () =>
      ({
        '--crop-scale': String(getCropScale(margin)),
      }) as React.CSSProperties,
    [margin],
  );

  useEffect(() => {
    localStorage.setItem('gemini-api-key', apiKey);
  }, [apiKey]);

  useEffect(() => {
    if (!referenceFile) {
      setReferenceUrl(null);
      return;
    }

    const nextUrl = URL.createObjectURL(referenceFile);
    setReferenceUrl(nextUrl);
    return () => URL.revokeObjectURL(nextUrl);
  }, [referenceFile]);

  const replaceFrames = useCallback((nextFrames: Frame[]) => {
    frameUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    frameUrlsRef.current = nextFrames.map((frame) => frame.url);
    setFrames(nextFrames);
    setCurrentFrame(0);
  }, []);

  const replaceSheet = useCallback((blob: Blob, metadata: ContactSheetMetadata | null = null) => {
    if (sheetUrlRef.current) {
      URL.revokeObjectURL(sheetUrlRef.current);
    }

    const nextUrl = URL.createObjectURL(blob);
    sheetUrlRef.current = nextUrl;
    setSheetUrl(nextUrl);
    setSheetBlob(blob);
    setSheetMetadata(metadata);
  }, []);

  useEffect(() => {
    return () => {
      frameUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      if (sheetUrlRef.current) {
        URL.revokeObjectURL(sheetUrlRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!sheetBlob) {
      return;
    }

    let cancelled = false;
    setIsSlicing(true);
    setError('');
    setStatus(`Slicing ${totalFrames} frames`);

    sliceSheetToFrames(sheetBlob, gridSize)
      .then((nextFrames) => {
        if (cancelled) {
          revokeFrameList(nextFrames);
          return;
        }

        replaceFrames(nextFrames);
        setIsPlaying(true);
        setStatus(`Ready: ${nextFrames.length} frames at ${nextFrames[0]?.width ?? 0}x${nextFrames[0]?.height ?? 0}`);
      })
      .catch((caughtError) => {
        if (!cancelled) {
          setError(getErrorMessage(caughtError));
          setStatus('Frame slicing failed');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsSlicing(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [gridSize, replaceFrames, sheetBlob, totalFrames]);

  useEffect(() => {
    if (!isPlaying || frames.length === 0) {
      return;
    }

    const interval = window.setInterval(() => {
      setCurrentFrame((index) => (index + 1) % frames.length);
    }, 1000 / framerate);

    return () => window.clearInterval(interval);
  }, [framerate, frames.length, isPlaying]);

  const handleReferenceFile = useCallback((file: File | undefined) => {
    if (!file) {
      return;
    }

    if (!file.type.startsWith('image/')) {
      setError('Reference file must be an image.');
      return;
    }

    setReferenceFile(file);
    setError('');
  }, []);

  const generate = async () => {
    const apiKeySnapshot = apiKey.trim();
    const promptSnapshot = prompt.trim();
    const gridSizeSnapshot = gridSize;
    const resolutionSnapshot = resolution;
    const framerateSnapshot = framerate;
    const marginSnapshot = margin;

    if (!apiKeySnapshot) {
      setError('Enter a Gemini API key.');
      return;
    }

    if (!promptSnapshot) {
      setError('Enter an animation prompt.');
      return;
    }

    setIsGenerating(true);
    setError('');
    setModelNotes('');
    setStatus('Sending request to Gemini');

    try {
      const ai = new GoogleGenAI({ apiKey: apiKeySnapshot });
      const parts: Part[] = [];

      if (referenceFile) {
        parts.push({
          inlineData: {
            data: await fileToBase64(referenceFile),
            mimeType: referenceFile.type || 'image/png',
          },
        });
      }

      parts.push({
        text: buildAnimationPrompt(promptSnapshot, gridSizeSnapshot, Boolean(referenceFile)),
      });

      const stream = await ai.models.generateContentStream({
        model: MODEL_ID,
        contents: [{ role: 'user', parts }],
        config: {
          imageConfig: {
            aspectRatio: '1:1',
            imageSize: resolutionSnapshot,
          },
          responseModalities: [Modality.IMAGE, Modality.TEXT],
        },
      });

      let latestImage: GeneratedImage | null = null;
      let noteBuffer = '';
      let imageCount = 0;

      setStatus(`Generating ${gridSizeSnapshot}x${gridSizeSnapshot} contact sheet`);

      for await (const chunk of stream) {
        if (chunk.text) {
          noteBuffer += chunk.text;
          setModelNotes(noteBuffer.trim());
        }

        const responseParts = chunk.candidates?.flatMap((candidate) => candidate.content?.parts ?? []) ?? [];
        for (const part of responseParts) {
          if (part.inlineData?.data) {
            latestImage = {
              data: part.inlineData.data,
              mimeType: part.inlineData.mimeType || 'image/png',
            };
            imageCount += 1;
            setStatus(`Received image ${imageCount}`);
          }
        }
      }

      if (!latestImage) {
        throw new Error('Gemini did not return an image.');
      }

      const blob = base64ToBlob(latestImage.data, latestImage.mimeType);
      const metadata = createContactSheetMetadata({
        prompt: promptSnapshot,
        gridSize: gridSizeSnapshot,
        resolution: resolutionSnapshot,
        framerate: framerateSnapshot,
        marginCrop: marginSnapshot,
      });
      const pngBlob = await createAnnotatedPng(blob, metadata);
      replaceSheet(pngBlob, metadata);
      setStatus('Received PNG contact sheet');
    } catch (caughtError) {
      setError(getErrorMessage(caughtError));
      setStatus('Generation failed');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleSheetUpload = async (file: File | undefined) => {
    if (!file) {
      return;
    }

    setExporting('sheet');
    setError('');
    setExportProgress('Reading contact sheet metadata');

    try {
      const metadata = await readContactSheetMetadata(file);

      if (!metadata) {
        throw new Error('No animation-generator metadata was found. Upload a PNG contact sheet exported from this app.');
      }

      setPrompt(metadata.prompt);
      setGridSize(metadata.gridSize);
      setResolution(metadata.resolution);
      setFramerate(metadata.framerate);
      setMargin(metadata.marginCrop);
      setModelNotes('');
      replaceSheet(file, metadata);
      setStatus(`Loaded ${metadata.gridSize}x${metadata.gridSize} PNG contact sheet`);
      setExportProgress('Contact sheet settings restored');
    } catch (caughtError) {
      setError(getErrorMessage(caughtError));
      setStatus('Contact sheet upload failed');
      setExportProgress('');
    } finally {
      setExporting(null);
    }
  };

  const downloadRawContactSheet = async () => {
    if (!sheetBlob) {
      return;
    }

    setExporting('sheet');
    setError('');
    setExportProgress('Preparing PNG contact sheet');

    try {
      const metadata = createContactSheetMetadata({
        prompt,
        gridSize,
        resolution,
        framerate,
        marginCrop: margin,
      });
      const pngBlob = await createAnnotatedPng(sheetBlob, metadata);
      downloadBlob(pngBlob, `gemini-contact-sheet-${gridSize}x${gridSize}.png`);
      setSheetMetadata(metadata);
      setExportProgress('PNG contact sheet downloaded');
    } catch (caughtError) {
      setError(getErrorMessage(caughtError));
      setExportProgress('PNG contact sheet export failed');
    } finally {
      setExporting(null);
    }
  };

  const exportAnimation = async (format: AnimationExportFormat) => {
    if (frames.length === 0) {
      return;
    }

    setExporting(format);
    setError('');
    setExportProgress(`Preparing ${format.toUpperCase()}`);

    try {
      const blob =
        format === 'gif'
          ? await encodeGif(frames, framerate, margin, setExportProgress)
          : await encodeMp4(frames, framerate, margin, setExportProgress);

      downloadBlob(blob, `gemini-animation-${gridSize}x${gridSize}-${framerate}fps.${format}`);
      setExportProgress(`${format.toUpperCase()} downloaded`);
    } catch (caughtError) {
      setError(getErrorMessage(caughtError));
      setExportProgress(`${format.toUpperCase()} export failed`);
    } finally {
      setExporting(null);
    }
  };

  const currentFrameUrl = frames[currentFrame]?.url ?? null;
  const controlsDisabled = isGenerating || isSlicing || exporting !== null;

  return (
    <main className="app-shell">
      <section className="workspace">
        <div className="topbar">
          <div>
            <p className="eyebrow">Gemini image animation grid</p>
            <h1>Contact sheet to playback</h1>
          </div>
          <div className="model-pill" title="Gemini image generation model">
            {MODEL_ID}
          </div>
        </div>

        <div className="layout">
          <aside className="control-panel" aria-label="Generation controls">
            <label className="field">
              <span>
                <KeyRound size={16} />
                Gemini API key
              </span>
              <input
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="AIza..."
                type="password"
                autoComplete="off"
              />
            </label>

            <label className="field prompt-field">
              <span>
                <WandSparkles size={16} />
                Prompt
              </span>
              <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={7} />
            </label>

            <div
              className={`drop-zone ${isDragging ? 'dragging' : ''}`}
              onDragOver={(event) => {
                event.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setIsDragging(false);
                handleReferenceFile(event.dataTransfer.files[0]);
              }}
            >
              <input
                id="reference-upload"
                type="file"
                accept="image/*"
                onChange={(event) => handleReferenceFile(event.target.files?.[0])}
              />
              {referenceUrl ? (
                <div className="reference-preview">
                  <img src={referenceUrl} alt="Reference" />
                  <button
                    type="button"
                    className="icon-button remove-reference"
                    onClick={() => setReferenceFile(null)}
                    aria-label="Remove reference image"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ) : (
                <label htmlFor="reference-upload" className="drop-label">
                  <UploadCloud size={26} />
                  <span>Drop or upload reference image</span>
                </label>
              )}
            </div>

            <div className="control-group">
              <div className="group-title">
                <SlidersHorizontal size={16} />
                Grid
              </div>
              <div className="segmented" aria-label="Grid size">
                {N_VALUES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={gridSize === value ? 'active' : ''}
                    onClick={() => setGridSize(value)}
                    disabled={controlsDisabled}
                  >
                    {value}
                  </button>
                ))}
              </div>
              <div className="microcopy">{totalFrames} frames</div>
            </div>

            <div className="control-group">
              <div className="group-title">
                <ImageUp size={16} />
                Resolution
              </div>
              <div className="segmented resolution" aria-label="Output resolution">
                {RESOLUTION_VALUES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={resolution === value ? 'active' : ''}
                    onClick={() => setResolution(value)}
                    disabled={controlsDisabled}
                  >
                    {value}
                  </button>
                ))}
              </div>
            </div>

            <label className="range-field">
              <span>Framerate</span>
              <output>{framerate} fps</output>
              <input
                type="range"
                min="1"
                max="30"
                step="1"
                value={framerate}
                onChange={(event) => setFramerate(Number(event.target.value))}
              />
            </label>

            <label className="range-field">
              <span>Margin crop</span>
              <output>{margin}%</output>
              <input
                type="range"
                min="0"
                max="25"
                step="1"
                value={margin}
                onChange={(event) => setMargin(Number(event.target.value))}
                disabled={!sheetBlob || controlsDisabled}
              />
            </label>

            <button type="button" className="primary-button" onClick={generate} disabled={isGenerating}>
              {isGenerating ? <Loader2 className="spin" size={18} /> : <WandSparkles size={18} />}
              Generate frames
            </button>

            <input
              ref={sheetUploadInputRef}
              className="hidden-input"
              type="file"
              accept="image/png"
              onChange={(event) => {
                handleSheetUpload(event.target.files?.[0]);
                event.currentTarget.value = '';
              }}
            />

            <div className="sheet-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => sheetUploadInputRef.current?.click()}
                disabled={controlsDisabled}
              >
                <UploadCloud size={17} />
                Upload sheet
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={downloadRawContactSheet}
                disabled={!sheetBlob || exporting !== null}
              >
                <Download size={17} />
                Raw PNG
              </button>
            </div>

            {sheetMetadata && (
              <div className="microcopy">
                Sheet metadata: {sheetMetadata.gridSize}x{sheetMetadata.gridSize}, {sheetMetadata.resolution},{' '}
                {sheetMetadata.framerate} fps, {sheetMetadata.marginCrop}% crop
              </div>
            )}
          </aside>

          <section className="preview-panel" aria-label="Animation preview">
            <div className="status-row">
              <div>
                <span className="status-label">Status</span>
                <strong>{status}</strong>
              </div>
              {(isGenerating || isSlicing || exporting) && <Loader2 className="spin muted-icon" size={18} />}
            </div>

            {error && <div className="error-box">{error}</div>}

            <div className="player-grid">
              <div className="player-stage">
                {currentFrameUrl ? (
                  <div className="frame-crop" style={cropStyle}>
                    <img src={currentFrameUrl} alt={`Frame ${currentFrame + 1}`} />
                  </div>
                ) : (
                  <div className="empty-state">
                    <Film size={34} />
                    <span>No frames generated</span>
                  </div>
                )}
              </div>

              <div className="side-stack">
                <div className="sheet-preview">
                  {sheetUrl ? <img src={sheetUrl} alt="Generated contact sheet" /> : <div className="placeholder-tile" />}
                </div>
                <div className="playback-controls">
                  <button
                    type="button"
                    className="icon-button play-button"
                    onClick={() => setIsPlaying((value) => !value)}
                    disabled={frames.length === 0}
                    aria-label={isPlaying ? 'Pause animation' : 'Play animation'}
                  >
                    {isPlaying ? <Pause size={18} /> : <Play size={18} />}
                  </button>
                  <div className="frame-counter">
                    {frames.length > 0 ? `${currentFrame + 1} / ${frames.length}` : '0 / 0'}
                  </div>
                </div>
                <div className="download-row">
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => exportAnimation('mp4')}
                    disabled={frames.length === 0 || exporting !== null}
                  >
                    <Download size={17} />
                    MP4
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => exportAnimation('gif')}
                    disabled={frames.length === 0 || exporting !== null}
                  >
                    <Download size={17} />
                    GIF
                  </button>
                </div>
                {exportProgress && <div className="microcopy export-progress">{exportProgress}</div>}
              </div>
            </div>

            <div className="frame-strip" style={{ '--frame-columns': gridSize } as React.CSSProperties}>
              {frames.map((frame) => (
                <button
                  key={frame.url}
                  type="button"
                  className={frame.index === currentFrame ? 'active-frame' : ''}
                  onClick={() => {
                    setCurrentFrame(frame.index);
                    setIsPlaying(false);
                  }}
                  aria-label={`Select frame ${frame.index + 1}`}
                >
                  <span className="frame-crop" style={cropStyle}>
                    <img src={frame.url} alt="" />
                  </span>
                </button>
              ))}
            </div>

            {modelNotes && (
              <details className="model-notes">
                <summary>Model notes</summary>
                <pre>{modelNotes}</pre>
              </details>
            )}
          </section>
        </div>
      </section>
    </main>
  );
}

function buildAnimationPrompt(prompt: string, gridSize: number, hasReference: boolean) {
  const referenceLine = hasReference
    ? 'Use the reference image for style, palette, character design, texture, and visual language.'
    : 'Create a cohesive style, palette, character design, texture, and visual language.';

  return [
    `Create a ${gridSize * gridSize}-frame animation contact sheet arranged as a ${gridSize} by ${gridSize} square grid.`,
    'Frames must read left to right, top to bottom, like animation thumbnails.',
    'Every cell must be the same square size and must touch adjacent cells edge-to-edge.',
    'The final output must be one single square contact sheet image with no outer border and no padding.',
    'Do not add gutters, margins, white gaps, transparent gaps, separator bands, dividing lines, grid lines, panel borders, boxes, strokes, or outlines between frames.',
    'White borders between frames are forbidden. Empty spacing between frames is forbidden.',
    'Fill every pixel of every cell with artwork all the way to the cell edges.',
    'Do not add any text anywhere: no frame numbers, no digits, no letters, no labels, no captions, no arrows, no watermarks, no signatures, no UI elements.',
    'Do not number the frames. Do not write 1, 2, 3, or any other visible character in the image.',
    'Only the artwork should change from frame to frame; the grid boundaries should be implied solely by equal-sized cells.',
    'Keep the subject centered enough that each cropped frame remains usable.',
    'Make the motion progress smoothly across adjacent frames and loop cleanly if possible.',
    referenceLine,
    `Animation prompt: ${prompt.trim()}`,
  ].join('\n');
}

function createContactSheetMetadata(settings: {
  prompt: string;
  gridSize: GridSize;
  resolution: OutputResolution;
  framerate: number;
  marginCrop: number;
}): ContactSheetMetadata {
  return {
    app: 'animation-generator',
    version: 1,
    model: MODEL_ID,
    prompt: settings.prompt.trim(),
    gridSize: settings.gridSize,
    resolution: settings.resolution,
    framerate: clampInteger(settings.framerate, 1, 30),
    marginCrop: clampInteger(settings.marginCrop, 0, 25),
    createdAt: new Date().toISOString(),
  };
}

async function createAnnotatedPng(blob: Blob, metadata: ContactSheetMetadata): Promise<Blob> {
  const pngBlob = await convertImageBlobToPng(blob);
  const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
  const annotated = addPngTextChunk(pngBytes, PNG_METADATA_KEY, encodeMetadataValue(metadata));
  return new Blob([uint8ToArrayBuffer(annotated)], { type: 'image/png' });
}

async function convertImageBlobToPng(blob: Blob): Promise<Blob> {
  const image = await loadImageSource(blob);
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  if (!context) {
    image.close?.();
    throw new Error('Could not create a canvas context for PNG conversion.');
  }

  canvas.width = image.width;
  canvas.height = image.height;
  context.drawImage(image.source, 0, 0);
  image.close?.();

  return canvasToBlob(canvas, 'image/png');
}

async function readContactSheetMetadata(blob: Blob): Promise<ContactSheetMetadata | null> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const encodedValue = readPngTextChunk(bytes, PNG_METADATA_KEY);

  if (!encodedValue) {
    return null;
  }

  return parseContactSheetMetadata(decodeMetadataValue(encodedValue));
}

function encodeMetadataValue(metadata: ContactSheetMetadata) {
  const json = JSON.stringify(metadata);
  return `json-b64:${bytesToBase64(new TextEncoder().encode(json))}`;
}

function decodeMetadataValue(value: string): unknown {
  if (!value.startsWith('json-b64:')) {
    throw new Error('Unsupported contact sheet metadata format.');
  }

  const jsonBytes = base64ToBytes(value.slice('json-b64:'.length));
  return JSON.parse(new TextDecoder().decode(jsonBytes));
}

function parseContactSheetMetadata(value: unknown): ContactSheetMetadata | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  const gridSizeValue = Number(record.gridSize);
  const resolutionValue = record.resolution;
  const promptValue = record.prompt;

  if (
    record.app !== 'animation-generator' ||
    !isGridSize(gridSizeValue) ||
    !isOutputResolution(resolutionValue) ||
    typeof promptValue !== 'string'
  ) {
    return null;
  }

  return {
    app: 'animation-generator',
    version: 1,
    model: typeof record.model === 'string' ? record.model : MODEL_ID,
    prompt: promptValue,
    gridSize: gridSizeValue,
    resolution: resolutionValue,
    framerate: clampInteger(Number(record.framerate), 1, 30),
    marginCrop: clampInteger(Number(record.marginCrop), 0, 25),
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : new Date().toISOString(),
  };
}

function addPngTextChunk(pngBytes: Uint8Array, keyword: string, text: string): Uint8Array {
  assertPngSignature(pngBytes);

  const outputChunks: Uint8Array[] = [pngBytes.slice(0, 8)];
  const textChunk = createPngChunk('tEXt', concatBytes([asciiBytes(keyword), new Uint8Array([0]), asciiBytes(text)]));
  let offset = 8;
  let inserted = false;

  while (offset < pngBytes.length) {
    const chunkLength = readUint32(pngBytes, offset);
    const typeOffset = offset + 4;
    const dataOffset = offset + 8;
    const crcOffset = dataOffset + chunkLength;
    const chunkEnd = crcOffset + 4;

    if (chunkEnd > pngBytes.length) {
      throw new Error('Invalid PNG chunk length.');
    }

    const chunkType = asciiString(pngBytes.slice(typeOffset, dataOffset));
    const chunkData = pngBytes.slice(dataOffset, crcOffset);

    if (chunkType === 'IEND' && !inserted) {
      outputChunks.push(textChunk);
      inserted = true;
    }

    if (!(chunkType === 'tEXt' && readPngTextKeyword(chunkData) === keyword)) {
      outputChunks.push(pngBytes.slice(offset, chunkEnd));
    }

    offset = chunkEnd;
  }

  if (!inserted) {
    throw new Error('Invalid PNG file: missing IEND chunk.');
  }

  return concatBytes(outputChunks);
}

function readPngTextChunk(pngBytes: Uint8Array, keyword: string): string | null {
  assertPngSignature(pngBytes);

  let offset = 8;
  let value: string | null = null;

  while (offset < pngBytes.length) {
    const chunkLength = readUint32(pngBytes, offset);
    const typeOffset = offset + 4;
    const dataOffset = offset + 8;
    const crcOffset = dataOffset + chunkLength;
    const chunkEnd = crcOffset + 4;

    if (chunkEnd > pngBytes.length) {
      throw new Error('Invalid PNG chunk length.');
    }

    const chunkType = asciiString(pngBytes.slice(typeOffset, dataOffset));
    const chunkData = pngBytes.slice(dataOffset, crcOffset);

    if (chunkType === 'tEXt' && readPngTextKeyword(chunkData) === keyword) {
      const separatorIndex = chunkData.indexOf(0);
      value = asciiString(chunkData.slice(separatorIndex + 1));
    }

    offset = chunkEnd;
  }

  return value;
}

function createPngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = asciiBytes(type);
  const chunk = new Uint8Array(12 + data.length);
  writeUint32(chunk, 0, data.length);
  chunk.set(typeBytes, 4);
  chunk.set(data, 8);
  writeUint32(chunk, 8 + data.length, crc32(concatBytes([typeBytes, data])));
  return chunk;
}

function readPngTextKeyword(data: Uint8Array): string | null {
  const separatorIndex = data.indexOf(0);

  if (separatorIndex < 1) {
    return null;
  }

  return asciiString(data.slice(0, separatorIndex));
}

function assertPngSignature(bytes: Uint8Array) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];

  if (bytes.length < signature.length || signature.some((byte, index) => bytes[index] !== byte)) {
    throw new Error('Raw contact sheet must be a PNG file.');
  }
}

async function sliceSheetToFrames(blob: Blob, gridSize: number): Promise<Frame[]> {
  const image = await loadImageSource(blob);
  const cellWidth = image.width / gridSize;
  const cellHeight = image.height / gridSize;
  const outputWidth = Math.max(2, Math.round(cellWidth));
  const outputHeight = Math.max(2, Math.round(cellHeight));
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  if (!context) {
    image.close?.();
    throw new Error('Could not create a canvas context.');
  }

  canvas.width = outputWidth;
  canvas.height = outputHeight;

  const frames: Frame[] = [];

  for (let row = 0; row < gridSize; row += 1) {
    for (let col = 0; col < gridSize; col += 1) {
      context.clearRect(0, 0, outputWidth, outputHeight);
      context.drawImage(
        image.source,
        col * cellWidth,
        row * cellHeight,
        cellWidth,
        cellHeight,
        0,
        0,
        outputWidth,
        outputHeight,
      );

      const frameBlob = await canvasToBlob(canvas, 'image/png');
      frames.push({
        index: frames.length,
        url: URL.createObjectURL(frameBlob),
        width: outputWidth,
        height: outputHeight,
      });
    }
  }

  image.close?.();
  return frames;
}

async function encodeGif(
  frames: Frame[],
  framerate: number,
  marginPercent: number,
  onProgress: (message: string) => void,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  const crop = getFrameCrop(frames[0], marginPercent);
  const width = crop.outputWidth;
  const height = crop.outputHeight;
  const context = canvas.getContext('2d', { willReadFrequently: true });

  if (!context) {
    throw new Error('Could not create a canvas context for GIF export.');
  }

  canvas.width = width;
  canvas.height = height;

  const gif = GIFEncoder();
  const delay = Math.round(1000 / framerate);

  for (const frame of frames) {
    onProgress(`Encoding GIF frame ${frame.index + 1} / ${frames.length}`);
    const image = await loadHtmlImage(frame.url);
    const frameCrop = getFrameCrop(frame, marginPercent);
    context.clearRect(0, 0, width, height);
    context.drawImage(
      image,
      frameCrop.sourceX,
      frameCrop.sourceY,
      frameCrop.sourceWidth,
      frameCrop.sourceHeight,
      0,
      0,
      width,
      height,
    );
    const imageData = context.getImageData(0, 0, width, height);
    const palette = quantize(imageData.data, 256, { format: 'rgb444' });
    const indexed = applyPalette(imageData.data, palette, 'rgb444');
    gif.writeFrame(indexed, width, height, {
      palette,
      delay,
      repeat: 0,
    });
  }

  gif.finish();
  return new Blob([gif.bytes() as BlobPart], { type: 'image/gif' });
}

async function encodeMp4(
  frames: Frame[],
  framerate: number,
  marginPercent: number,
  onProgress: (message: string) => void,
): Promise<Blob> {
  if (!('VideoEncoder' in window)) {
    throw new Error('MP4 export requires a browser with WebCodecs VideoEncoder support.');
  }

  const crop = getFrameCrop(frames[0], marginPercent);
  const width = makeEven(crop.outputWidth);
  const height = makeEven(crop.outputHeight);
  const codec = await getFirstEncodableVideoCodec(['avc'], {
    width,
    height,
    bitrate: QUALITY_HIGH,
  });

  if (!codec) {
    throw new Error('No H.264 encoder is available in this browser.');
  }

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: false });

  if (!context) {
    throw new Error('Could not create a canvas context for MP4 export.');
  }

  canvas.width = width;
  canvas.height = height;

  const target = new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat(),
    target,
  });
  const source = new CanvasSource(canvas, {
    codec,
    bitrate: QUALITY_HIGH,
  });

  output.addVideoTrack(source, { frameRate: framerate });
  await output.start();

  for (const frame of frames) {
    onProgress(`Encoding MP4 frame ${frame.index + 1} / ${frames.length}`);
    const image = await loadHtmlImage(frame.url);
    const frameCrop = getFrameCrop(frame, marginPercent);
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(
      image,
      frameCrop.sourceX,
      frameCrop.sourceY,
      frameCrop.sourceWidth,
      frameCrop.sourceHeight,
      0,
      0,
      width,
      height,
    );
    await source.add(frame.index / framerate, 1 / framerate, { keyFrame: frame.index === 0 });
  }

  await output.finalize();

  if (!target.buffer) {
    throw new Error('MP4 export did not produce a file.');
  }

  return new Blob([target.buffer], { type: 'video/mp4' });
}

async function loadImageSource(blob: Blob): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  close?: () => void;
}> {
  if ('createImageBitmap' in window) {
    const bitmap = await createImageBitmap(blob);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      close: () => bitmap.close(),
    };
  }

  const url = URL.createObjectURL(blob);
  try {
    const image = await loadHtmlImage(url);
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadHtmlImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not load image data.'));
    image.decoding = 'async';
    image.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('Could not encode canvas image.'));
      }
    }, type);
  });
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result ?? '');
      resolve(value.includes(',') ? value.split(',')[1] : value);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read reference image.'));
    reader.readAsDataURL(file);
  });
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return new Blob([bytes], { type: mimeType });
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = '';

  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }

  return window.btoa(binary);
}

function base64ToBytes(base64: string) {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

function uint8ToArrayBuffer(bytes: Uint8Array) {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function concatBytes(chunks: Uint8Array[]) {
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;

  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }

  return output;
}

function asciiBytes(value: string) {
  const bytes = new Uint8Array(value.length);

  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code > 0x7f) {
      throw new Error('PNG metadata keyword must be ASCII.');
    }

    bytes[index] = code;
  }

  return bytes;
}

function asciiString(bytes: Uint8Array) {
  let output = '';

  for (let index = 0; index < bytes.length; index += 1) {
    output += String.fromCharCode(bytes[index]);
  }

  return output;
}

function readUint32(bytes: Uint8Array, offset: number) {
  return (
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
  );
}

function writeUint32(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

let crcTable: Uint32Array | null = null;

function crc32(bytes: Uint8Array) {
  const table = getCrcTable();
  let crc = 0xffffffff;

  for (let index = 0; index < bytes.length; index += 1) {
    crc = table[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

function getCrcTable() {
  if (crcTable) {
    return crcTable;
  }

  crcTable = new Uint32Array(256);

  for (let index = 0; index < 256; index += 1) {
    let value = index;

    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }

    crcTable[index] = value >>> 0;
  }

  return crcTable;
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function makeEven(value: number) {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded - 1;
}

function getCropScale(marginPercent: number) {
  const margin = clampInteger(marginPercent, 0, 25) / 100;
  return 1 / (1 - margin * 2);
}

function getFrameCrop(frame: Frame, marginPercent: number) {
  const margin = clampInteger(marginPercent, 0, 25) / 100;
  const sourceX = frame.width * margin;
  const sourceY = frame.height * margin;
  const sourceWidth = Math.max(1, frame.width - sourceX * 2);
  const sourceHeight = Math.max(1, frame.height - sourceY * 2);

  return {
    sourceX,
    sourceY,
    sourceWidth,
    sourceHeight,
    outputWidth: Math.max(2, Math.round(sourceWidth)),
    outputHeight: Math.max(2, Math.round(sourceHeight)),
  };
}

function clampInteger(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) {
    return min;
  }

  return Math.min(max, Math.max(min, Math.round(value)));
}

function isGridSize(value: number): value is GridSize {
  return N_VALUES.includes(value as GridSize);
}

function isOutputResolution(value: unknown): value is OutputResolution {
  return RESOLUTION_VALUES.includes(value as OutputResolution);
}

function revokeFrameList(frames: Frame[]) {
  frames.forEach((frame) => URL.revokeObjectURL(frame.url));
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

export default App;
