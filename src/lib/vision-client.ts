'use client';

import type { FaceLandmarker, NormalizedLandmark } from '@mediapipe/tasks-vision';

export interface FrameVisionState {
  faceCount: number;
  landmarksDetected: boolean;
  ear: number;
  yawOffset: number;
}

let landmarkerPromise: Promise<FaceLandmarker> | null = null;
let faceApiPromise: Promise<typeof import('@vladmandic/face-api')> | null = null;

export async function getFaceLandmarker(): Promise<FaceLandmarker> {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const vision = await import('@mediapipe/tasks-vision');
      const fileset = await vision.FilesetResolver.forVisionTasks('/wasm/mediapipe');
      return vision.FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: '/models/mediapipe/face_landmarker.task',
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numFaces: 2,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: false,
      });
    })();
  }
  return landmarkerPromise;
}

export async function getFaceApi(): Promise<typeof import('@vladmandic/face-api')> {
  if (!faceApiPromise) {
    faceApiPromise = (async () => {
      const faceapi = await import('@vladmandic/face-api');
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri('/models/face-api'),
        faceapi.nets.faceLandmark68TinyNet.loadFromUri('/models/face-api'),
        faceapi.nets.faceRecognitionNet.loadFromUri('/models/face-api'),
      ]);
      return faceapi;
    })();
  }
  return faceApiPromise;
}

function dist2d(a: NormalizedLandmark, b: NormalizedLandmark): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

function computeEyeAspectRatio(
  landmarks: NormalizedLandmark[],
  indices: [number, number, number, number, number, number],
): number {
  const [p1, p2, p3, p4, p5, p6] = indices.map((i) => landmarks[i]);
  if (!p1 || !p2 || !p3 || !p4 || !p5 || !p6) return 0.3;
  const v1 = dist2d(p2, p6);
  const v2 = dist2d(p3, p5);
  const h = dist2d(p1, p4);
  if (h === 0) return 0.3;
  return (v1 + v2) / (2 * h);
}

export function analyzeLandmarks(landmarksList: NormalizedLandmark[][]): FrameVisionState {
  const faceCount = landmarksList.length;
  if (faceCount === 0) {
    return { faceCount: 0, landmarksDetected: false, ear: 0, yawOffset: 0 };
  }

  const lm = landmarksList[0];
  const leftEar = computeEyeAspectRatio(lm, [33, 160, 158, 133, 153, 144]);
  const rightEar = computeEyeAspectRatio(lm, [362, 385, 387, 263, 373, 380]);
  const ear = (leftEar + rightEar) / 2;

  const nose = lm[1];
  const leftCheek = lm[234];
  const rightCheek = lm[454];
  let yawOffset = 0;
  if (nose && leftCheek && rightCheek) {
    const span = rightCheek.x - leftCheek.x;
    if (Math.abs(span) > 0.01) {
      yawOffset = (nose.x - leftCheek.x) / span - 0.5;
    }
  }

  return {
    faceCount,
    landmarksDetected: true,
    ear: Number(ear.toFixed(3)),
    yawOffset: Number(yawOffset.toFixed(3)),
  };
}

export async function extractFaceEmbeddingFromVideo(
  video: HTMLVideoElement,
): Promise<{ embedding: number[]; faceCount: number; model: string }> {
  const faceapi = await getFaceApi();
  const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.45 });
  const detections = await faceapi
    .detectAllFaces(video, options)
    .withFaceLandmarks(true)
    .withFaceDescriptors();

  if (detections.length === 0) {
    throw new Error('No face detected for embedding extraction. Center your face in good lighting.');
  }
  if (detections.length > 1) {
    throw new Error(`Expected 1 face in frame, but detected ${detections.length}.`);
  }

  const descriptor = Array.from(detections[0].descriptor);
  return {
    embedding: descriptor,
    faceCount: detections.length,
    model: 'vladmandic-face-api-resnet-128d',
  };
}

export function formatCameraError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      return 'Camera permission was denied. Allow camera access in your browser site settings and reload.';
    }
    if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      return 'No camera was found on this device. Connect a webcam or use the human-review fallback.';
    }
    if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      return 'Your camera is currently in use by another application. Close the other app or use human review.';
    }
  }
  return err instanceof Error ? err.message : 'Unable to start camera.';
}
