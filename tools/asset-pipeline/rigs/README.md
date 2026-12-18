# Rig landmarks

One JSON file per character, consumed by `src/rig-avatar.mjs`:

```json
{ "id": "girli", "note": "…",
  "body": { "leftShoulder": [x, y], "rightShoulder": …, "leftElbow": …, "leftWrist": …,
            "leftHip": …, "leftKnee": …, "leftAnkle": …, "nose": [x, y], … },
  "face": [[x, y], … 478 points] }
```

All coordinates are **model space in metres** (the converted 1.70 m model, +x = the character's left, +y up), front view only; depth is recovered by `rig-avatar` from ray casts into the mesh. "left"/"right" are the character's own sides.

## How they are made

1. Render orthographic front views of the converted GLB with `src/render-ortho.mjs`:
   - body: `NOGRID=1 FRONT=1 node src/render-ortho.mjs model.glb body.png` → 400 px/m, x −0.6…0.6, y 0…1.8;
   - face: `NOGRID=1 FRONT=1 FACE=<face.x>,<eyeY − 0.03> node src/render-ortho.mjs model.glb face.png` → 1600 px/m, a 0.26 m square centred there (`face.x` / `eyeY` from `packages/shared/src/avatar-models.ts`).
2. Serve `landmarks/detect.html` next to the PNGs from any static server and open it in Chrome. It loads MediaPipe Tasks Vision (Pose Landmarker heavy + Face Landmarker, from the official CDN) and exposes `runPose(names)` / `runFace(names)`, which return normalized landmarks per image.
3. Convert normalized image coordinates to model space:
   - body: `x = −0.6 + nx·1.2`, `y = 1.8 − ny·1.8` (Pose indices: shoulders 11/12, elbows 13/14, wrists 15/16, hips 23/24, knees 25/26, ankles 27/28, nose 0; MediaPipe's "left" is the subject's left);
   - face: `x = face.x − 0.13 + nx·0.26`, `y = (eyeY − 0.03) + 0.13 − ny·0.26`.
4. Sanity-check the result: irises 468 (character's right, −x) and 473 (+x) should sit on the painted irises, and the rigged render with `MORPH=jawOpen:0.8` should open the mouth along the lips.

Landmarks only describe where body parts are on a static mesh; no photos or camera data of real people are involved.
