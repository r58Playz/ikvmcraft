from __future__ import annotations

import base64
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "report-ci-failure.py"
spec = importlib.util.spec_from_file_location("report_ci_failure", SCRIPT)
reporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reporter)


class CiFailureReporterTest(unittest.TestCase):
    def report(self, attachments):
        return {"suites": [{"specs": [{"tests": [{"results": [{"attachments": attachments}]}]}]}]}

    def test_inline_playwright_text_is_decoded(self):
        text = "Actual managed exception, not only a timeout\nframe 1\n"
        value = self.report([{"name": "minecraft-runtime-output", "contentType": "text/plain", "body": base64.b64encode(text.encode()).decode()}])
        self.assertIn(text, "".join(reporter.text_attachments(value)))

    def test_screenshots_and_invalid_base64_are_not_reported(self):
        value = self.report([
            {"contentType": "image/png", "body": base64.b64encode(b"not text").decode()},
            {"contentType": "text/plain", "body": "invalid base64!"},
            {"contentType": "text/plain", "path": "/not-an-authorized-input/secret.txt"},
        ])
        self.assertEqual(list(reporter.text_attachments(value)), [])

    def test_runtime_output_is_not_displaced_by_timeout_log(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            results = root / "results.json"
            actual = "REAL_RUNTIME_FAILURE_CAUSE"
            results.write_text(json.dumps(self.report([{"contentType": "text/plain", "body": base64.b64encode(actual.encode()).decode()}])))
            log = root / "test.log"
            log.write_text("Proxy timeout summary\n" * 4000)
            # Match the workflow's directory-then-log argument order.
            text = reporter.collect_text([root, log])[-12000:]
            self.assertIn(actual, text)
            self.assertTrue(text.endswith(actual))

    def test_long_runtime_attachment_preserves_startup_and_latest_error(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            text = "STARTUP_EXCEPTION\n" + "repeated GC log\n" * 5000 + "LATEST_FRAME_FAILURE"
            (root / "results.json").write_text(json.dumps(self.report([{"contentType": "text/plain", "body": base64.b64encode(text.encode()).decode()}])))
            excerpt = reporter.collect_text([root])[-12000:]
            self.assertIn("STARTUP_EXCEPTION", excerpt)
            self.assertIn("LATEST_FRAME_FAILURE", excerpt)
            self.assertIn("runtime output elided", excerpt)

    def test_annotation_chunks_preserve_tail_and_escape_workflow_commands(self):
        with tempfile.TemporaryDirectory() as name:
            log = Path(name) / "link.log"
            log.write_text("earlier log\n" * 4000 + "%\r\nLAST EXCEPTION")
            output = subprocess.check_output([sys.executable, str(SCRIPT), "--title", "Native link failed", str(log)], text=True)
            chunks = output.splitlines()
            self.assertEqual(len(chunks), 4)
            self.assertIn("LAST EXCEPTION", chunks[-1])
            self.assertIn("%25%0A", chunks[-1])
            self.assertEqual(reporter.escape("%\r\n"), "%25%0D%0A")
            self.assertTrue(all(line.startswith("::error title=Native link failed (") for line in chunks))


if __name__ == "__main__":
    unittest.main()
