"""Run core tests and pinned Hermes probes in a credential-free child process."""
import argparse
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PIN = "eb8d21f482142c236550762ebdb5df4004c39696"
PROJECT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--hermes-source", type=Path, required=True)
    parser.add_argument("--hermes-python", type=Path, required=True)
    parser.add_argument("--hermes-site-packages", type=Path, required=True)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--surface", action="store_true")
    parser.add_argument("--browser-node", type=Path)
    parser.add_argument("--browser-node-modules", type=Path)
    parser.add_argument("--browser-executable", type=Path)
    args = parser.parse_args()
    if args.surface:
        if not all((args.browser_node, args.browser_node_modules, args.browser_executable)):
            parser.error("surface certification requires the browser runtime paths")
        from learning_os.surface.certification import certify, CertificationError
        args.core_python = Path(sys.executable)
        try:
            _, report = certify(args)
        except CertificationError as exc:
            report = exc.report
        if args.report:
            args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(report, indent=2))
        return 0 if report.get("offline_activation_permitted") else 1
    commit = subprocess.run(["git", "-C", str(args.hermes_source), "rev-parse", "HEAD"],
                            check=True, capture_output=True, text=True).stdout.strip()
    if commit != PIN:
        raise SystemExit("Installed Hermes commit differs from the verified pin; adapter probes refused.")
    suite = unittest.defaultTestLoader.loadTestsFromNames([
        "tests.learning_os.test_harness", "tests.learning_os.test_adapter"])
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    report = {"hermes_commit": commit, "core_adapter_unit_tests": result.testsRun,
              "core_failures": len(result.failures), "core_errors": len(result.errors),
              "core_skips": len(result.skipped), "learner_facing_activation": "disabled",
              "kimi_calls": 0, "full_v1_acceptance": False}
    with tempfile.TemporaryDirectory(prefix="learning-os-offline-") as scratch:
        # Only infrastructure variables; inherit neither keys nor provider/profile configuration.
        env = {name: os.environ[name] for name in ("SystemRoot", "WINDIR", "COMSPEC", "PATH") if name in os.environ}
        env.update({"HERMES_HOME": scratch, "HOME": scratch, "USERPROFILE": scratch,
                    "APPDATA": scratch, "LOCALAPPDATA": scratch, "TEMP": scratch, "TMP": scratch,
                    "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1", "HERMES_ENABLE_PROJECT_PLUGINS": "0"})
        command = [str(args.hermes_python), "-I", "-S", "-B", "-X", "utf8",
                   str(PROJECT / "tests/learning_os/runtime_checks.py"), str(args.hermes_source.resolve()),
                   str(args.hermes_site_packages.resolve()), str(PROJECT), scratch]
        completed = subprocess.run(command, cwd=scratch, env=env, timeout=120)
        result_path = Path(scratch) / "runtime-result.json"
        if result_path.exists():
            report.update(json.loads(result_path.read_text(encoding="utf-8")))
        else:
            report["runtime_error"] = "isolated worker failed before producing test results"
        report["offline_tests_passed"] = result.wasSuccessful() and completed.returncode == 0
    if args.report:
        args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
    return 0 if report["offline_tests_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
