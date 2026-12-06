"""Build-cache isolation and distribution completeness, without toolchain downloads."""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[1]


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), TOOLS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


keys = load("ci-cache-key")
site = load("verify-site")


class CacheKeysTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        for name in ("Makefile", "loader/IkvmWasm.cs", "loader/Directory.Build.targets", "native/graphics/backend.c",
                     "native/webgl2/forbid-worker-webgpu.js", "build-ikvmc.py", "ikvmc.sh", "build-tools/MergeLwjglCompat.java",
                     "frontend/src/Launcher.tsx", "frontend/src/dotnet/resources.js", "split-resources.py", "docs/webgl2-native.md"):
            self.write(name, "initial")
        self.write("Makefile", "STATICS_RELEASE=fna-a\nIKVM_RELEASE=ikvm-a\n")
        self.write("build-tools/ci-cache-key.py", "key implementation v1")
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)
        subprocess.run(["git", "add", "."], cwd=self.root, check=True)
        self.initial = self.compute()

    def write(self, name, contents):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(contents)

    def compute(self, sdk="11.0.100", platform="Linux-X64"):
        return keys.cache_keys(self.root, sdk, platform)

    def assert_changed(self, names):
        updated = self.compute()
        for name in ("runtime", "native", "dependencies"):
            if name in names:
                self.assertNotEqual(updated[name], self.initial[name], name)
            else:
                self.assertEqual(updated[name], self.initial[name], name)

    def test_ui_and_documentation_edits_reuse_runtime(self):
        self.write("frontend/src/Launcher.tsx", "updated launcher")
        self.write("docs/webgl2-native.md", "updated documentation")
        self.assert_changed([])

    def test_loader_changes_invalidate_only_compiled_runtime(self):
        self.write("loader/IkvmWasm.cs", "changed managed entry point")
        self.assert_changed(["runtime"])

    def test_msbuild_targets_invalidate_runtime(self):
        self.write("loader/Directory.Build.targets", "different WebCIL task overlay")
        self.assert_changed(["runtime"])

    def test_native_changes_invalidate_all_derived_outputs(self):
        self.write("native/graphics/backend.c", "changed desktop backend")
        self.assert_changed(["runtime", "native", "dependencies"])

    def test_worker_guard_is_a_native_build_input(self):
        self.write("native/webgl2/forbid-worker-webgpu.js", "changed worker guard")
        self.assert_changed(["runtime", "native", "dependencies"])

    def test_dependency_release_changes_invalidate_all_outputs(self):
        self.write("Makefile", "STATICS_RELEASE=fna-a\nIKVM_RELEASE=new-pinned-release\n")
        self.assert_changed(["runtime", "native", "dependencies"])
        self.assertNotEqual(self.compute()["dependencies-prefix"], self.initial["dependencies-prefix"])

    def test_recipe_change_can_reuse_downloads_but_not_derived_outputs(self):
        self.write("Makefile", "STATICS_RELEASE=fna-a\nIKVM_RELEASE=ikvm-a\nGRAPHICS_JOBS=4\n")
        self.assert_changed(["runtime", "native", "dependencies"])
        self.assertEqual(self.compute()["dependencies-prefix"], self.initial["dependencies-prefix"])

    def test_bundle_compiler_changes_do_not_rebuild_native_only_binary(self):
        self.write("ikvmc.sh", "changed compiler flags")
        self.assert_changed(["runtime", "dependencies"])

    def test_java_bridge_changes_invalidate_managed_builds(self):
        self.write("build-tools/MergeLwjglCompat.java", "changed legacy bridge")
        self.assert_changed(["runtime", "dependencies"])

    def test_resource_loader_invalidates_compiled_payload(self):
        self.write("frontend/src/dotnet/resources.js", "new chunk loader")
        self.assert_changed(["runtime"])

    def test_cache_restoration_does_not_change_keys(self):
        for name in ("loader/obj/output.o", "loader/bin/output.dll", "loader/Generated.targets",
                     "loader/ikvmc-manifest.g.json", "frontend/public/_framework/dotnet.js", "statics/ikvmc_lwjgl3.dll"):
            self.write(name, "generated/cache data")
        self.assertEqual(self.compute(), self.initial)

    def test_dotnet_version_cannot_reuse_compiled_managed_runtime(self):
        updated = self.compute(sdk="11.0.101")
        self.assertNotEqual(updated["runtime"], self.initial["runtime"])
        self.assertNotEqual(updated["dependencies"], self.initial["dependencies"])
        self.assertEqual(updated["native"], self.initial["native"])

    def test_aot_and_optimization_flags_cannot_reuse_wrong_runtime(self):
        for aot, opt in (("false", "false"), ("true", "true")):
            updated = keys.cache_keys(self.root, "11.0.100", "Linux-X64", aot, opt)
            self.assertNotEqual(updated["runtime"], self.initial["runtime"])
            self.assertEqual(updated["native"], self.initial["native"])
            self.assertEqual(updated["dependencies"], self.initial["dependencies"])

    def test_platform_separates_every_cache(self):
        for name in self.initial:
            self.assertNotEqual(self.compute(platform="Linux-ARM64")[name], self.initial[name])

    def test_key_implementation_changes_invalidate_every_cache(self):
        self.write("build-tools/ci-cache-key.py", "key implementation v2")
        self.assert_changed(["runtime", "native", "dependencies"])

    def test_invalid_identity_is_rejected(self):
        with self.assertRaises(ValueError):
            self.compute(platform="Linux/../../other")


class SiteVerificationTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.write("_framework/dotnet.js", "// compiled bootstrap")
        self.write("_framework/dotnet.native.abc.js", "// compiled native glue")
        self.write("_framework/split-resources.js", "// real resource loader copied by build")
        self.write("_framework/dotnet.native.wasm0", "part")
        self.write("_framework/dotnet.native.wasm1", "more")
        self.write("_framework/split-resources.json", json.dumps({"dotnet.native.wasm": {"size": 8, "parts": 2}}))
        self.write("graphics/build-info.json", json.dumps({"desktopEntryPoints": 1048, "exceptionHandling": "wasm-standard"}))
        for name in site.LICENSES:
            self.write(f"graphics/licenses/{name}", "Unit-test license fixture")
        self.write("image/lib/modules", "Unit-test runtime image fixture")
        self.write("index.html", '<div id="app"></div>')
        self.write("game.html", '<div id="game"></div>')
        self.write("coi-serviceworker.js", "// isolation worker")
        self.write("assets/launcher-test.js", "// launcher bundle")

    def write(self, name, contents):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(contents)

    def test_complete_site_and_runtime_pass(self):
        self.assertGreater(site.verify(self.root), 0)
        self.assertGreater(site.verify(self.root, runtime_only=True), 0)

    def test_runtime_cache_does_not_require_old_frontend_build(self):
        (self.root / "index.html").unlink()
        (self.root / "game.html").unlink()
        self.assertGreater(site.verify(self.root, runtime_only=True), 0)
        with self.assertRaisesRegex(ValueError, "Missing required site asset"):
            site.verify(self.root)

    def test_missing_native_chunk_is_rejected(self):
        (self.root / "_framework/dotnet.native.wasm1").unlink()
        with self.assertRaisesRegex(ValueError, "Missing split framework chunk"):
            site.verify(self.root)

    def test_truncated_native_chunk_is_rejected(self):
        self.write("_framework/dotnet.native.wasm1", "bad")
        with self.assertRaisesRegex(ValueError, "Wrong split framework size"):
            site.verify(self.root)

    def test_path_traversal_in_manifest_is_rejected(self):
        self.write("_framework/split-resources.json", json.dumps({"../outside.wasm": {"size": 8, "parts": 2}}))
        with self.assertRaisesRegex(ValueError, "Invalid framework resource name"):
            site.verify(self.root)

    def test_invalid_chunk_count_is_rejected(self):
        self.write("_framework/split-resources.json", json.dumps({"dotnet.native.wasm": {"size": 8, "parts": 0}}))
        with self.assertRaisesRegex(ValueError, "Invalid split framework resource"):
            site.verify(self.root)

    def test_missing_java_image_is_rejected(self):
        (self.root / "image/lib/modules").unlink()
        with self.assertRaisesRegex(ValueError, "Missing Java runtime image"):
            site.verify(self.root)

    def test_legacy_eh_payload_is_rejected(self):
        self.write("graphics/build-info.json", json.dumps({"desktopEntryPoints": 1048, "exceptionHandling": "wasm-legacy"}))
        with self.assertRaisesRegex(ValueError, "standardized-EH"):
            site.verify(self.root)

    def test_missing_license_is_rejected(self):
        (self.root / "graphics/licenses" / site.LICENSES[0]).unlink()
        with self.assertRaisesRegex(ValueError, "Missing required site asset"):
            site.verify(self.root)

    def test_native_glue_is_required(self):
        (self.root / "_framework/dotnet.native.abc.js").unlink()
        with self.assertRaisesRegex(ValueError, "native runtime JavaScript"):
            site.verify(self.root)

    def test_readme_or_jekyll_is_not_a_deployment(self):
        self.write("index.html", "<html>README</html>")
        with self.assertRaisesRegex(ValueError, "not the built launcher"):
            site.verify(self.root)

    def test_site_size_limit_is_still_enforced(self):
        with patch.object(site, "PAGES_LIMIT", 1):
            with self.assertRaisesRegex(ValueError, "1 GiB limit"):
                site.verify(self.root)


if __name__ == "__main__":
    unittest.main()
