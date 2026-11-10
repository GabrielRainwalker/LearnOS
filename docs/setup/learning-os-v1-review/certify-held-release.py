"""Developer orchestration: retain the real fresh certificate until review.

Uses the existing exhaustive certifier and release issuer unchanged. There is
no report-import authority, provider activation, credential access or learner
profile. EOF/cancellation discards the in-memory certificate. This is never the
ordinary learner launcher and never authorizes any real model request.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[3]))
from learning_os.app.certification import certify,parser
from learning_os.app.release import issue_release


def main():
    cli=parser()
    cli.set_defaults(state_directory=None)
    cli.add_argument('--source-pdf',type=Path,required=True)
    cli.add_argument('--poppler',type=Path,required=True)
    args=cli.parse_args()
    certificate,report=certify(args)
    command='ISSUE_OFFLINE_RELEASE:'+certificate.path.name+':'+certificate.fingerprints['application']
    print('FRESH OFFLINE CERTIFICATE HELD '+str(certificate.path),flush=True)
    print(json.dumps({k:report[k] for k in ('python_tests','browser_renderer_checks','completed_stages')}),flush=True)
    print('PUBLICATION COMMAND '+command,flush=True)
    # Exact trusted terminal input only; nothing is read from a browser, model,
    # copied report or database approval field. The issuer rehashes all bindings.
    if sys.stdin.readline().strip()!=command:
        print('OFFLINE RELEASE NOT ISSUED',flush=True)
        return 1
    authority=issue_release(certificate,args)
    print('OFFLINE RELEASE ISSUED '+authority.release_id,flush=True)
    return 0


if __name__=='__main__':raise SystemExit(main())
