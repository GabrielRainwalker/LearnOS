"""Synthetic numeric diagnostics only; never certification or activation."""
import argparse
import cProfile
import json
import pstats
import unittest
from pathlib import Path
from tests.learning_os.test_library_surface import LibrarySurfaceTests


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--report',type=Path,required=True)
    args=parser.parse_args()
    case=LibrarySurfaceTests('test_forms_are_domain_specific_and_public_without_private_verifier_fields')
    profile=cProfile.Profile();profile.enable()
    result=unittest.TextTestRunner(verbosity=2).run(unittest.TestSuite([case]));profile.disable()
    if not result.wasSuccessful() or result.skipped:return 1
    stats=pstats.Stats(profile)
    rows={}
    for (_,_,name),values in stats.stats.items():
        if name in ('_expected_signature','_signature','_validate_schema','library_package','_require'):
            rows[name]={'calls':values[1],'self_seconds':values[2],'cumulative_seconds':values[3]}
    report={'scope':'synthetic-library-progress-diagnostic','public_progress_seconds':case.evidence['public_progress_seconds'],
            'functions':rows,'total_profiled_seconds':stats.total_tt,'real_kimi_calls':0,'certification':False}
    with args.report.open('x',encoding='utf-8') as stream:json.dump(report,stream,indent=2)
    print(json.dumps(report));return 0


if __name__=='__main__':raise SystemExit(main())
