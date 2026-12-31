"""Disposable exact-origin outbox evidence, not a delivery service."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
QUEUE = HERE.parent / 'cloud-occurrences' / 'queue.sql'
OUTCOME = HERE.parent / 'cloud-execution-fixture' / 'outcome.sql'
WORKSPACE_A = 'aaaaaaaa-0000-4000-8000-000000000101'
WORKSPACE_B = 'aaaaaaaa-0000-4000-8000-000000000102'
OWNER_A = 'aaaaaaaa-0000-4000-8000-000000000111'
OWNER_B = 'aaaaaaaa-0000-4000-8000-000000000112'
ROUTINE_A = 'aaaaaaaa-0000-4000-8000-000000000121'
ROUTINE_B = 'aaaaaaaa-0000-4000-8000-000000000122'
WORKER = 'aaaaaaaa-0000-4000-8000-000000000131'
CONVERSATION = 'aaaaaaaa-0000-4000-8000-000000000141'
SIBLING = 'aaaaaaaa-0000-4000-8000-000000000142'
UUID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')


def verify(single_user=False):
    if os.name != 'posix' or os.geteuid() == 0 or not __debug__:
        raise RuntimeError('Run as an unprivileged POSIX user with assertions enabled.')
    psql = shutil.which('psql')
    bin_dir = Path(os.environ.get('PG_BINDIR') or Path(shutil.which('postgres') or '/missing/postgres').parent).resolve()
    client = bin_dir / 'psql'
    if not client.is_file() and psql:
        client = Path(psql).resolve()
    tools = [bin_dir / 'initdb', bin_dir / 'postgres']
    if not single_user:
        tools.append(client)
    for tool in tools:
        if not tool.is_file():
            raise RuntimeError('Set PG_BINDIR to a verified PostgreSQL installation and provide psql.')
    with tempfile.TemporaryDirectory(prefix='nimmee-result-delivery-') as tmp:
        root = Path(tmp)
        data, sock = root / 'db', root / 's'
        sock.mkdir(mode=0o700)
        env = {'PATH': str(bin_dir) + os.pathsep + os.defpath, 'HOME': str(root), 'LANG': 'C', 'LC_ALL': 'C',
               'PGHOST': str(sock), 'PGPORT': '5432', 'PGDATABASE': 'postgres', 'PGUSER': 'test_admin', 'PGCLIENTENCODING': 'UTF8'}
        init = [str(bin_dir / 'initdb'), '-D', str(data), '-U', 'test_admin', '--auth-local=trust', '--auth-host=reject',
                '--locale=C', '--encoding=UTF8', '-c', 'shared_buffers=16MB', '-c', 'max_connections=8']
        if share_dir := os.environ.get('PG_SHAREDIR'):
            init += ['-L', str(Path(share_dir).resolve())]
        subprocess.run(init, env=env, stdout=subprocess.DEVNULL, check=True, timeout=30)
        server_cmd = [str(bin_dir / 'postgres'), '-D', str(data), '-k', str(sock), '-c', 'listen_addresses=',
                      '-c', 'unix_socket_permissions=0700', '-c', 'timezone=UTC', '-c', 'autovacuum=off']

        def query(sql, error=None):
            if single_user:
                statement = re.sub(r'\n[ \t]*\n+', '\n', sql.strip()) + '\n\n'
                result = subprocess.run([str(bin_dir / 'postgres'), '--single', '-j', '-D', str(data), 'postgres'],
                                        input=statement, text=True, capture_output=True, env=env, timeout=12)
                if error is not None:
                    assert error in result.stderr and re.search(r'\bERROR:', result.stderr), result.stderr
                    return None
                if result.returncode or re.search(r'\b(?:ERROR|FATAL|PANIC):', result.stderr):
                    raise RuntimeError(result.stderr.strip())
                values = re.findall(r'^\s+1: [^=\n]+ = "(.*)"\s+\(typeid = [^\n]+$', result.stdout, re.MULTILINE)
                return '\n'.join(values)
            result = subprocess.run([str(client), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], input=sql,
                                    text=True, capture_output=True, env=env, timeout=12)
            if error is None:
                if result.returncode:
                    raise RuntimeError(result.stderr.strip())
                return result.stdout.strip()
            assert result.returncode != 0 and error in result.stderr, result.stderr
            return None

        def wait_server(server):
            for _ in range(100):
                if server.poll() is not None:
                    raise RuntimeError('Disposable PostgreSQL exited.')
                try:
                    if query('SELECT 1;') == '1':
                        assert query('SHOW listen_addresses;') == ''
                        assert query('SHOW unix_socket_permissions;') == '0700'
                        return
                except RuntimeError:
                    time.sleep(.05)
            raise RuntimeError('Disposable PostgreSQL startup timed out.')

        def transaction(sql, *, read_only=False, error=None):
            mode = ' READ ONLY' if read_only else ''
            return query(f"BEGIN ISOLATION LEVEL SERIALIZABLE{mode}; "
                         f"SET LOCAL statement_timeout='6s'; {sql}; COMMIT;", error)

        def accepted(workspace, routine, hour):
            slot = f'2027-02-01T{hour:02}:00:00Z'
            following = f'2027-02-01T{hour + 1:02}:00:00Z'
            scope = f"SET LOCAL nimmee.workspace_id='{workspace}'; "
            run = transaction(scope + f"SELECT cloud_queue.enqueue('{routine}',1,1,'{slot}','{following}','{slot}')")
            assert UUID.fullmatch(run)
            claim = json.loads(transaction(scope + f"SELECT cloud_queue.claim_delivery('{WORKER}','{slot}')"))
            assert (claim['run'], claim['generation']) == (run, 1)
            assert transaction(scope + f"SELECT cloud_queue.accept_delivery('{run}','{WORKER}',1,'{slot}')") == 't'
            return run

        def bind(workspace, owner, run, conversation, mode):
            transaction("INSERT INTO fixture_result.origin(workspace,run_id,owner_id,conversation,mode) "
                        f"VALUES ('{workspace}','{run}','{owner}','{conversation}','{mode}')")

        def finish(workspace, owner, run, status, detail, *, error=None, rollback=False):
            sql = f"SELECT fixture_result.finish('{workspace}','{owner}','{run}','{status}','{detail}')"
            if rollback:
                return query(f'BEGIN ISOLATION LEVEL SERIALIZABLE; {sql}; ROLLBACK;')
            return transaction(sql, error=error)

        def observe(workspace, owner, conversation, run):
            raw = transaction(f"""
                SELECT json_build_array(o.workspace,o.run_id,o.conversation,o.message_id,r.status,r.summary)
                FROM fixture_result.outbox o
                JOIN fixture_result.origin b USING(workspace,run_id,conversation)
                JOIN fixture_result.outcome r USING(workspace,run_id)
                WHERE o.workspace='{workspace}' AND b.owner_id='{owner}'
                    AND o.conversation='{conversation}' AND o.run_id='{run}'
            """, read_only=True)
            return json.loads(raw) if raw else None

        def snapshot():
            return [
                query(f'SELECT row_to_json(r)::text FROM {table} r ORDER BY (row_to_json(r)::text) COLLATE "C";')
                for table in ('cloud_queue.routine', 'cloud_queue.occurrence', 'fixture_result.origin',
                              'fixture_result.outcome', 'fixture_result.outbox')
            ]

        def stop(server):
            if server is not None and server.poll() is None:
                server.send_signal(signal.SIGTERM)
                try:
                    if server.wait(timeout=12) != 0:
                        raise RuntimeError('Disposable PostgreSQL did not stop cleanly.')
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()
                    raise

        with (root / 'server.log').open('w') as log:
            server = None if single_user else subprocess.Popen(server_cmd, env=env, stdout=log, stderr=log)
            try:
                if server is not None:
                    wait_server(server)
                print('Native PostgreSQL', query('SHOW server_version;'),
                      '(single-user, no client socket)' if single_user else '(private AF_UNIX, TCP disabled)')
                for source in (QUEUE, OUTCOME):
                    query(source.read_text(encoding='utf-8'))
                query(f"""CREATE ROLE fixture_untrusted NOLOGIN NOSUPERUSER NOBYPASSRLS;
                    INSERT INTO cloud_queue.routine(workspace,id,owner_id,revision,grant_revision,enabled,next_due)
                    VALUES ('{WORKSPACE_A}','{ROUTINE_A}','{OWNER_A}',1,1,true,'2027-02-01T00:00:00Z'),
                           ('{WORKSPACE_B}','{ROUTINE_B}','{OWNER_B}',1,1,true,'2027-02-01T00:00:00Z');""")
                quiet = accepted(WORKSPACE_A, ROUTINE_A, 0)
                failed = accepted(WORKSPACE_A, ROUTINE_A, 1)
                sibling = accepted(WORKSPACE_A, ROUTINE_A, 2)
                foreign = accepted(WORKSPACE_B, ROUTINE_B, 0)
                bind(WORKSPACE_A, OWNER_A, quiet, CONVERSATION, 'silent-success')
                bind(WORKSPACE_A, OWNER_A, failed, CONVERSATION, 'silent-success')
                bind(WORKSPACE_A, OWNER_A, sibling, SIBLING, 'full')
                bind(WORKSPACE_B, OWNER_B, foreign, CONVERSATION, 'full')

                assert finish(WORKSPACE_A, OWNER_A, quiet, 'succeeded', 'Quiet sample') == quiet
                assert observe(WORKSPACE_A, OWNER_A, CONVERSATION, quiet) is None
                assert query(f"SELECT status || ':' || summary FROM fixture_result.outcome WHERE run_id='{quiet}';") == 'succeeded:Quiet sample'
                before = snapshot()
                assert finish(WORKSPACE_A, OWNER_A, failed, 'failed', 'Failure sample', rollback=True) == failed
                assert snapshot() == before
                assert finish(WORKSPACE_A, OWNER_A, failed, 'failed', 'Failure sample') == failed
                row = observe(WORKSPACE_A, OWNER_A, CONVERSATION, failed)
                assert row is not None and UUID.fullmatch(row[3])
                assert row == [WORKSPACE_A, failed, CONVERSATION, row[3], 'failed', 'Failure sample']
                assert finish(WORKSPACE_A, OWNER_A, sibling, 'succeeded', 'Sibling sample') == sibling
                assert finish(WORKSPACE_B, OWNER_B, foreign, 'succeeded', 'Foreign sample') == foreign
                sibling_row = observe(WORKSPACE_A, OWNER_A, SIBLING, sibling)
                foreign_row = observe(WORKSPACE_B, OWNER_B, CONVERSATION, foreign)
                assert sibling_row is not None and sibling_row[4:] == ['succeeded', 'Sibling sample']
                assert foreign_row is not None and foreign_row[4:] == ['succeeded', 'Foreign sample']
                assert len({row[3], sibling_row[3], foreign_row[3]}) == 3
                for scope in ((WORKSPACE_A, OWNER_A, SIBLING, failed),
                              (WORKSPACE_A, OWNER_B, CONVERSATION, failed),
                              (WORKSPACE_B, OWNER_B, CONVERSATION, failed),
                              (WORKSPACE_A, OWNER_A, CONVERSATION, foreign)):
                    assert observe(*scope) is None
                for table in ('origin', 'outcome', 'outbox'):
                    transaction(f'SET LOCAL ROLE fixture_untrusted; SELECT * FROM fixture_result.{table}',
                                read_only=True, error='permission denied')
                finish(WORKSPACE_A, OWNER_B, failed, 'failed', 'Failure sample', error='fixture_outcome_denied')
                durable = snapshot()
                if server is not None:
                    stop(server)
                    server = subprocess.Popen(server_cmd, env=env, stdout=log, stderr=log)
                    wait_server(server)
                assert snapshot() == durable
                assert observe(WORKSPACE_A, OWNER_A, CONVERSATION, failed) == row
                assert observe(WORKSPACE_A, OWNER_A, CONVERSATION, quiet) is None
                assert finish(WORKSPACE_A, OWNER_A, failed, 'failed', 'Failure sample') == failed
                finish(WORKSPACE_A, OWNER_A, failed, 'succeeded', 'Different sample', error='fixture_outcome_conflict')
                assert snapshot() == durable
                assert query(f"SELECT count(*) FROM fixture_result.outbox WHERE message_id='{row[3]}';") == '1'
                print('PASS: exact origin, silent persisted success, visible failure envelope, rollback, '
                      'stable replay, cross-owner/workspace/origin denial; ' +
                      ('durable rows across independent single-user engine launches (no client reconnect)'
                       if single_user else 'read reconnect and clean PostgreSQL restart'))
            finally:
                stop(server)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--single-user', action='store_true', help='native offline SQL check, without client reconnect evidence')
    verify(parser.parse_args().single_user)
