import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadCapture(picture, manipulated) {
  const source = readFileSync(new URL("../src/api/capture.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  const calls = { picture: undefined, actions: undefined, options: undefined };
  const context = vm.createContext({
    module,
    exports: module.exports,
    require(id) {
      if (id === "expo-image-manipulator") return {
        SaveFormat: { JPEG: "jpeg" },
        manipulateAsync: async (uri, actions, options) => {
          calls.manipulate = { uri, actions, options };
          return manipulated;
        },
      };
      throw new Error(`Unexpected capture dependency: ${id}`);
    },
  });
  vm.runInContext(compiled, context, { filename: "capture.ts" });
  return {
    calls,
    camera: { current: { takePictureAsync: async (options) => { calls.picture = options; return picture; } } },
    captureFaceImage: module.exports.captureFaceImage,
  };
}

test("face capture crops landscape frames to the enrollment aspect ratio before resizing", async () => {
  const { calls, camera, captureFaceImage } = loadCapture(
    { uri: "file:landscape", width: 3824, height: 2868 },
    { uri: "file:bounded", width: 480, height: 640, base64: "bounded-jpeg" },
  );
  const result = await captureFaceImage(camera);

  assert.deepEqual(JSON.parse(JSON.stringify(calls.picture)), { quality: 0.95, base64: false, skipProcessing: false });
  assert.equal(calls.manipulate.uri, "file:landscape");
  assert.deepEqual(JSON.parse(JSON.stringify(calls.manipulate.actions)), [
    { crop: { originX: 836.5, originY: 0, width: 2151, height: 2868 } },
    { resize: { width: 480, height: 640 } },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.manipulate.options)), { compress: 0.95, base64: true, format: "jpeg" });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { image: "bounded-jpeg" });
});

test("face capture preserves an already portrait 3:4 frame and rejects missing output", async () => {
  const bounded = loadCapture(
    { uri: "file:portrait", width: 2868, height: 3824 },
    { uri: "file:bounded", width: 480, height: 640, base64: "portrait-jpeg" },
  );
  const result = await bounded.captureFaceImage(bounded.camera);
  assert.deepEqual(JSON.parse(JSON.stringify(bounded.calls.manipulate.actions)), [
    { crop: { originX: 0, originY: 0, width: 2868, height: 3824 } },
    { resize: { width: 480, height: 640 } },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { image: "portrait-jpeg" });

  const missing = loadCapture(
    { uri: "file:missing", width: 2868, height: 3824 },
    { uri: "file:missing-output", width: 480, height: 640 },
  );
  await assert.rejects(missing.captureFaceImage(missing.camera), /did not return a processed frame/);
});
