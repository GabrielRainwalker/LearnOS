"""Browser acceptance includes actual runtime and server/session restart."""
import json
import subprocess
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path

from learning_os.surface.projection import PROJECT
from learning_os.surface.server import LocalSurface, _AcceptancePermit
from learning_os.surface.session import SurfaceSession, InstalledRuntime
from learning_os.surface.browser_owner import isolated_browser_env
from tests.learning_os.test_harness import FIXTURE, proposal


class BrowserCheckFailure(RuntimeError):
    def __init__(self, diagnostics):
        self.diagnostics = diagnostics
        super().__init__('browser_acceptance_failed: ' + (diagnostics.get('stderr') or 'invalid_browser_report'))


def run_browser_child(node, script, spec_path, scratch, *, phase):
    started = time.monotonic()
    try:
        completed = subprocess.run([str(node), str(PROJECT / 'tests/learning_os' / script), str(spec_path)],
                                   capture_output=True, text=True, encoding='utf-8', env=isolated_browser_env(scratch),
                                   cwd=scratch, timeout=90)
    except subprocess.TimeoutExpired as error:
        def output(value):
            return value.decode('utf-8', errors='replace') if isinstance(value, bytes) else value or ''
        raise BrowserCheckFailure({'phase': phase, 'script': script, 'exit_code': None, 'timeout_seconds': 90,
                                   'stdout': output(error.stdout), 'stderr': output(error.stderr),
                                   'elapsed_seconds': round(time.monotonic() - started, 3)}) from error
    diagnostics = {'phase': phase, 'script': script, 'exit_code': completed.returncode,
                   'stdout': completed.stdout, 'stderr': completed.stderr,
                   'elapsed_seconds': round(time.monotonic() - started, 3)}
    if completed.returncode:
        raise BrowserCheckFailure(diagnostics)
    try:
        report = json.loads(completed.stdout)
        if not isinstance(report, dict) or report.get('failures', report.get('browser_failures')) != 0:
            raise ValueError('browser_report_not_successful')
        field, expected = ('renderer_checks', 6) if phase == 'renderer' else ('browser_checks', {'first': 28, 'resume': 25, 'budget': 8}[phase])
        if type(report.get(field)) is not int or report[field] != expected or not isinstance(report.get('checks'), list) or len(report['checks']) != expected:
            raise ValueError('incomplete_browser_checks')
        return report
    except (ValueError, TypeError) as error:
        raise BrowserCheckFailure(diagnostics) from error


def run_browser(source, python, dependencies, node, node_modules, browser, *, runtime_factory=None):
    reports = []
    with tempfile.TemporaryDirectory(prefix="learning-os-browser-") as scratch:
        scratch = Path(scratch)
        database, journal = scratch / "core.db", scratch / "journal.db"
        runtime = runtime_factory(source, python, dependencies, journal) if runtime_factory else InstalledRuntime(source, python, dependencies)
        with ExitStack() as lifetime:
            if hasattr(runtime, 'close'):
                lifetime.callback(runtime.close)
            renderer_spec = scratch / 'renderer-spec.json'
            renderer_spec.write_text(json.dumps({'browser': str(browser), 'nodeModules': str(node_modules)}), encoding='utf-8')
            renderer = run_browser_child(node, 'browser_renderer_checks.cjs', renderer_spec, scratch, phase='renderer')
            for phase in ("first", "resume"):
                session = SurfaceSession(database, journal, runtime)
                surface = LocalSurface(session, _AcceptancePermit()).start()
                try:
                    spec = {"url": surface.url, "browser": str(browser), "nodeModules": str(node_modules),
                            "fixture": FIXTURE, "hint": proposal()["instruction"], "phase": phase}
                    path = scratch / "browser-spec.json"
                    path.write_text(json.dumps(spec), encoding="utf-8")
                    reports.append(run_browser_child(node, 'surface_browser_checks.cjs', path, scratch, phase=phase))
                    if phase == "first":
                        if runtime.calls != 1 or session.snapshot()["hint_level"] != "H2":
                            raise AssertionError("browser generation/assistance mismatch")
                    else:
                        attempts = session.harness.attempts(session.session_id)
                        if runtime.calls != 2 or len(attempts) != 2 or attempts[1]["parent_id"] != attempts[0]["id"] or attempts[1]["eligible"]:
                            raise AssertionError("browser retry/mastery mismatch")
                        if session.harness.state(session.session_id)["slots"]:
                            raise AssertionError("assisted browser attempt wrote mastery")
                finally:
                    surface.close()
                    session.close()
    return {"browser_checks": sum(r["browser_checks"] for r in reports), "browser_failures": 0,
            "browser_restart": "passed", "browser_generations": 2, "phases": reports, 'renderer': renderer}
