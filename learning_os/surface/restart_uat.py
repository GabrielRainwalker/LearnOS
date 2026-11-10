"""Fresh offline certification plus restart of an EXISTING reviewed TEMP catalog.

Never seed/import material, accept a saved certificate, or open real state.
"""
import json
import sqlite3
from pathlib import Path
from learning_os.surface.catalog_launcher import validate_development_root,run_development
from learning_os.surface.certification import parser
from learning_os.surface.projection import PROJECT

RUNS=PROJECT/'docs/setup/learning-os-7a-runs'


def reviewed_temp_state(root):
    from learning_os.ingestion.pdf import PDF_SHA
    folder=validate_development_root(root)
    marker=folder/'.catalog-development.json'
    if (not marker.is_file() or json.loads(marker.read_text())!=
            {'kind':'learning-os-6c-disposable','source_sha256':PDF_SHA}):
        raise ValueError('existing_reviewed_temp_state_required')
    database=folder/'learning-os.sqlite3';journal=folder/'surface.sqlite3'
    for path in (database,journal):
        if not path.is_file() or path.resolve()!=path.absolute():raise ValueError('existing_temp_database_required')
    # Do not upgrade, initialize or attach any database during preflight.
    db=sqlite3.connect(database.as_uri()+'?mode=ro',uri=True)
    try:
        if db.execute('SELECT version FROM metadata').fetchall()!=[(4,)]:
            raise ValueError('existing_reviewed_v4_required')
    finally:db.close()
    return folder


def main():
    cli=parser();cli.set_defaults(state_directory=None)
    cli.add_argument('--source-pdf',type=Path,required=True);cli.add_argument('--poppler',type=Path,required=True)
    cli.add_argument('--enable-development-catalog',action='store_true')
    args=cli.parse_args()
    if args.enable_offline_surface or args.report or args.state_directory is None:
        raise ValueError('explicit_existing_temp_state_required')
    args.state_directory=reviewed_temp_state(args.state_directory)
    from learning_os.surface.catalog_certification import certify
    from learning_os.surface.phase7a_certification import protected_snapshot
    before=protected_snapshot()
    try:certificate,report=certify(args,immutable_root=RUNS)
    finally:
        if protected_snapshot()!=before:raise RuntimeError('prior_evidence_or_protected_state_changed')
    print(json.dumps({k:report[k] for k in ('focused_passed','python_tests','browser_renderer_checks',
        'completed_stages','immutable_run_directory')}),flush=True)
    if args.enable_development_catalog:run_development(args,certificate)
    return 0


if __name__=='__main__':raise SystemExit(main())
