"""Fresh executable certification, never activation by importing a JSON report."""
import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
import time
import unittest
import traceback
from concurrent.futures import ThreadPoolExecutor, Future
from pathlib import Path

from learning_os.surface.projection import PROJECT, PIN, verify_skills
from learning_os.surface.session import InstalledRuntime, SurfaceSession, isolated_env
from learning_os.surface.server import LocalSurface, _CertifiedPermit

APPLICATION_SUFFIXES={'.py','.pyc','.html','.cjs','.ps1','.json','.yaml','.vbs','.cmd'}
APPLICATION_DIRECTORIES=('learning_os','tests/learning_os','scripts','Learning_OS.vbs')


class CertificationError(RuntimeError):
    def __init__(self, report):
        super().__init__("offline_certification_failed")
        self.report = report


def digest_tree(root, suffixes, *, directories=None):
    root = Path(root).resolve()
    digest = hashlib.sha256()
    selected = [root / part for part in directories] if directories else [root]
    files = set()
    for directory in selected:
        if directory.is_file():
            files.add(directory)
        elif directory.is_dir():
            files.update(path for path in directory.rglob("*") if path.is_file() and path.suffix.lower() in suffixes
                         and not any(part in ({".git", "node_modules"} if ".pyc" in suffixes else {".git", "__pycache__", "node_modules"}) for part in path.relative_to(root).parts))
    if not files:
        raise RuntimeError("empty_code_fingerprint")
    for path in sorted(files):
        if not path.resolve().is_relative_to(root):
            raise RuntimeError("fingerprint_path_escape")
        digest.update(str(path.relative_to(root)).replace("\\", "/").encode())
        digest.update(b"\0")
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def _fingerprint_values(args, tree):
    verify_skills()
    commit = subprocess.run(["git", "-C", str(args.hermes_source), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    if commit != PIN:
        raise RuntimeError("installed_commit_changed")
    result = {
        "hermes_commit": commit,
        "application": tree(PROJECT, APPLICATION_SUFFIXES,directories=APPLICATION_DIRECTORIES),
        "hermes_code": tree(args.hermes_source, {".py", ".pyc"}, directories=["agent", "hermes_cli", "tools", "__pycache__"]),
        "hermes_provider_registry": tree(args.hermes_source, {".py", ".pyc", ".yaml"}, directories=["providers", "plugins/model-providers"]),
        "hermes_root_code": hashlib.sha256(b"".join(hashlib.sha256(p.read_bytes()).digest() for p in sorted(Path(args.hermes_source).glob("*.py")))).hexdigest(),
        "dependencies": tree(args.hermes_site_packages, {".py", ".pyc", ".pyd", ".dll"}),
    }
    for name in ("core_python", "hermes_python", "browser_node", "browser_executable"):
        result[name] = hashlib.sha256(Path(getattr(args, name)).read_bytes()).hexdigest()
    result["hermes_python_library"] = tree(Path(args.hermes_python).parent, {".py", ".pyc", ".dll", ".pyd"}, directories=["Lib", "DLLs"])
    result["hermes_python_dlls"] = hashlib.sha256(b"".join(hashlib.sha256(p.read_bytes()).digest() for p in sorted(Path(args.hermes_python).parent.glob("*.dll")))).hexdigest()
    result['core_python_library'] = tree(Path(args.core_python).parent, {'.py', '.pyc', '.pyd', '.dll', '.pem', '.json'}, directories=['Lib', 'DLLs'])
    if getattr(args,'app_release',False):
        from learning_os.app.browser_integrity import runtime_digest
        result['browser_runtime']=runtime_digest(args.browser_executable,tree=tree)
        core=Path(args.core_python).parent
        result['desktop_python']=hashlib.sha256((core/'pythonw.exe').read_bytes()).hexdigest()
        result['desktop_tcl']=tree(core,{'.tcl','.tk','.tm','.enc','.dll'},directories=['tcl'])
        result['core_python_dlls']=hashlib.sha256(b''.join(hashlib.sha256(p.read_bytes()).digest()
            for p in sorted(core.glob('*.dll')))).hexdigest()
    result['hermes_tls_data'] = tree(Path(args.hermes_site_packages) / 'certifi', {'.pem', '.py', '.pyc'})
    import tzdata
    result['budget_timezone_data'] = tree(Path(tzdata.__file__).parent / 'zoneinfo', {''})
    result["browser_driver"] = tree(Path(args.browser_node_modules) / "playwright-core", {".js", ".json"})
    result["browser_api"] = tree(Path(args.browser_node_modules) / "playwright", {".js", ".json"})
    result["runtime_configuration"] = hashlib.sha256(json.dumps({
        name: str(getattr(args, name)) for name in ("hermes_source", "hermes_python", "hermes_site_packages", "browser_node", "browser_node_modules", "browser_executable")
    }, sort_keys=True).encode()).hexdigest()
    from learning_os.harness.evidence import load_package,MANIFEST,PROJECT as EVIDENCE_PROJECT
    package=load_package()
    result['source_package']=package['package_hash']
    result['source_manifest']=hashlib.sha256(MANIFEST.read_bytes()).hexdigest()
    result['source_material']=hashlib.sha256((EVIDENCE_PROJECT/'p_pdf_plan/ponder_test.txt').read_bytes()).hexdigest()
    if getattr(args,'complete_session',False):
        result['complete_session_configuration']=hashlib.sha256(json.dumps({
            'owned_browser':True,'mock_scenario':getattr(args,'mock_scenario','normal'),
            'source_package':package['package_hash'],'saved_drafts':'explicit',
            'real_provider':False},sort_keys=True).encode()).hexdigest()
    if getattr(args,'ingestion',False):
        from learning_os.ingestion.pdf import read_source,CONFIG
        result['imported_document']=hashlib.sha256(read_source(args.source_pdf)).hexdigest()
        result['pdf_configuration']=hashlib.sha256(json.dumps(CONFIG,sort_keys=True).encode()).hexdigest()
        result['pdf_toolchain']=tree(Path(args.poppler).parent,{'.exe','.dll'})
    return result


def fingerprints(args, *, timings=None):
    """Rehash every selected byte on every call; overlap independent file I/O.

    No cross-call cache, metadata substitution, skipped roots or detached jobs.
    The original tree hashing/path checks and deterministic digest ordering are
    unchanged. All work joins before admission or failure is returned.
    """
    started = time.perf_counter()
    def read_tree(*args, **kwargs):
        before = time.perf_counter()
        return digest_tree(*args, **kwargs), time.perf_counter() - before
    with ThreadPoolExecutor(max_workers=4, thread_name_prefix='learning-os-hash') as pool:
        result = _fingerprint_values(args, lambda *a, **k: pool.submit(read_tree, *a, **k))
        for name, value in result.items():
            if isinstance(value, Future):
                digest, seconds = value.result()
                result[name] = digest
                if timings is not None: timings[name + '_seconds'] = round(seconds, 6)
    if timings is not None: timings['total_seconds'] = round(time.perf_counter() - started, 6)
    return result


def assert_unchanged(args, expected, *, timings=None):
    actual = fingerprints(args) if timings is None else fingerprints(args, timings=timings)
    if actual != expected:
        raise RuntimeError("certified_code_or_configuration_changed")


def certify(args):
    before = fingerprints(args)
    report = {"hermes_commit": PIN, "fingerprints": before, "offline_activation_permitted": False,
              "kimi_calls": 0, "live_provider_certification": False, "full_v1_acceptance": False}
    with tempfile.TemporaryDirectory(prefix="learning-os-certification-", ignore_cleanup_errors=True) as scratch:
        scratch = Path(scratch)
        common = ["--hermes-source", str(args.hermes_source), "--hermes-python", str(args.hermes_python),
                  "--hermes-site-packages", str(args.hermes_site_packages)]
        baseline_path = scratch / "baseline.json"
        baseline = subprocess.run([str(args.core_python), "-B", "-X", "utf8", str(PROJECT / "tests/learning_os/run_offline.py"),
                                   *common, "--report", str(baseline_path)], cwd=PROJECT, env=isolated_env(scratch), timeout=150)
        if baseline.returncode or not baseline_path.exists():
            report["blocker"] = "original_regression_suite_failed"
            raise CertificationError(report)
        original = json.loads(baseline_path.read_text(encoding="utf-8"))
        if (original.get("core_adapter_unit_tests") != 38 or original.get("hermes_boundary_tests") != 8
                or not original.get("offline_tests_passed") or original.get("core_skips") or original.get("runtime_skips")
                or original.get("unexpected_guard_events")):
            report["blocker"] = "original_46_tests_not_reproduced"
            raise CertificationError(report)
        report["original_tests"] = original
        suite = unittest.defaultTestLoader.loadTestsFromNames([
            "tests.learning_os.test_authorization", "tests.learning_os.test_surface", "tests.learning_os.test_surface_activation",
            "tests.learning_os.test_browser_runner"])
        unit = unittest.TextTestRunner(verbosity=2).run(suite)
        report["surface_unit_tests"] = unit.testsRun
        report["surface_unit_failures"] = len(unit.failures)
        report["surface_unit_errors"] = len(unit.errors)
        report["surface_unit_skips"] = len(unit.skipped)
        if not unit.wasSuccessful() or unit.skipped:
            report["blocker"] = "surface_unit_security_failed"
            raise CertificationError(report)
        runtime_path = scratch / "runtime.json"
        try:
            # Suite wall time includes isolated interpreter/plugin startup for
            # every test. Per-worker (45s) and agent budgets remain unchanged.
            runtime = subprocess.run([str(args.core_python), "-B", "-X", "utf8", "-m", "tests.learning_os.surface_runtime_checks",
                                      *common, "--report", str(runtime_path)], cwd=PROJECT, env=isolated_env(scratch), timeout=900)
        except subprocess.TimeoutExpired:
            report['blocker'] = 'actual_runtime_suite_watchdog'
            raise CertificationError(report) from None
        if runtime_path.exists():
            report["surface_runtime"] = json.loads(runtime_path.read_text(encoding="utf-8"))
        if runtime.returncode or not runtime_path.exists():
            report["blocker"] = "actual_runtime_security_failed"
            raise CertificationError(report)
        from tests.learning_os.surface_browser_runner import run_browser
        try:
            report["browser"] = run_browser(args.hermes_source, args.hermes_python, args.hermes_site_packages,
                                            args.browser_node, args.browser_node_modules, args.browser_executable)
        except Exception as error:
            report["blocker"] = "browser_acceptance_failed"
            report['browser_failure'] = {'type': type(error).__name__, 'message': str(error), 'traceback': traceback.format_exc(),
                                        'process': getattr(error, 'diagnostics', None)}
            raise CertificationError(report) from error
    assert_unchanged(args, before)
    report.update(offline_activation_permitted=True, model_input_isolation="passed", learner_output_isolation="passed",
                  activation_scope="fresh_supervisor_only_offline_stub", native_cli_activation="disabled")
    # This live object is produced only after running the tests and checking code.
    # It is not serialized and cannot be recovered from the diagnostic report.
    return _CertifiedPermit(before), report


def parser():
    parser = argparse.ArgumentParser()
    for name in ("core-python", "hermes-source", "hermes-python", "hermes-site-packages", "browser-node", "browser-node-modules", "browser-executable"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--enable-offline-surface", action="store_true")
    parser.add_argument("--report", type=Path)
    parser.add_argument("--state-directory", type=Path, default=PROJECT / ".learning-os-offline-state")
    return parser


def main():
    args = parser().parse_args()
    try:
        permit, report = certify(args)
    except CertificationError as exc:
        report = exc.report
        if args.report:
            args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(report, indent=2))
        return 1
    if args.report:
        args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2), flush=True)
    if not args.enable_offline_surface:
        return 0
    assert_unchanged(args, permit.fingerprints)
    directory = args.state_directory.resolve()
    # This milestone owns separate application state; never target a Hermes home.
    if any(part.lower() in {".hermes", "profiles"} for part in directory.parts):
        raise RuntimeError("live_profile_state_path_refused")
    directory.mkdir(parents=True, exist_ok=True)
    runtime = InstalledRuntime(args.hermes_source, args.hermes_python, args.hermes_site_packages)
    runtime.verify = lambda: assert_unchanged(args, permit.fingerprints)
    session = SurfaceSession(directory / "learning-os.sqlite3", directory / "surface.sqlite3", runtime)
    surface = LocalSurface(session, permit).start()
    print("Offline surface (local stub only): " + surface.url, flush=True)
    try:
        while surface.thread.is_alive():
            time.sleep(.5)
    except KeyboardInterrupt:
        pass
    finally:
        surface.close()
        session.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
