"""Dedicated isolated service test. Never accepts an existing database host."""
from pathlib import Path
import os
import shutil
import signal
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
BILLING = HERE.parent / 'billing'
BIN = Path(os.environ.get('PG_BINDIR', Path(shutil.which('initdb') or '/missing/initdb').parent)).resolve()
SHARE = os.environ.get('PG_SHAREDIR')
A = 'aaaaaaaa-0000-4000-8000-000000000101'
B = 'aaaaaaaa-0000-4000-8000-000000000102'
OWNER_A = 'aaaaaaaa-0000-4000-8000-000000000111'
OWNER_B = 'aaaaaaaa-0000-4000-8000-000000000112'
OWNER_C = 'aaaaaaaa-0000-4000-8000-000000000113'
ROUTINE_A = 'aaaaaaaa-0000-4000-8000-000000000121'
ROUTINE_B = 'aaaaaaaa-0000-4000-8000-000000000122'
ROUTINE_C = 'aaaaaaaa-0000-4000-8000-000000000123'


def check_delegation_locks(cli, env, query):
    issuer = 'https://locks.example.invalid'
    for index, table in enumerate(('member', 'device', 'identity_link', 'delegation'), start=1):
        subject = f'aaaaaaaa-0000-4000-8000-{index:012d}'
        external_subject = f'lock-{table}'
        identity = f"workspace = '{A}' AND subject = '{subject}'"
        exact_row = {
            'member': identity,
            'device': f'{identity} AND device = 1',
            'identity_link': f"issuer = '{issuer}' AND external_subject = '{external_subject}'",
            'delegation': f"{identity} AND device = 1 AND routine = '{ROUTINE_A}' AND worker = '{subject}'",
        }[table]
        query(f"""INSERT INTO fixture_access.member VALUES ('{A}','{subject}',1,true);
            INSERT INTO fixture_access.device VALUES ('{A}','{subject}',1,1,true);
            INSERT INTO fixture_access.identity_link VALUES ('{issuer}','{external_subject}','{subject}',1,true);
            INSERT INTO fixture_access.delegation VALUES
                ('{issuer}','{external_subject}','{A}','{subject}',1,'{ROUTINE_A}','{subject}',1,1,1,1,1,1,2,0,true);""")
        check_authority = f"""
            PERFORM fixture_access.require_enrollment('{A}','{subject}',1,1,1);
            PERFORM fixture_access.require_delegation(jsonb_build_object(
                'issuer','{issuer}','externalSubject','{external_subject}','workspace','{A}',
                'subject','{subject}','device',1,'routine','{ROUTINE_A}','worker','{subject}',
                'linkRevision',1,'memberRevision',1,'deviceRevision',1,'epoch',1,'grantRevision',1,
                'delegationRevision',1,'nowMs',1,'maximum',0));
        """
        update = f'UPDATE fixture_access.{table} SET revision = 2 WHERE {exact_row} AND revision = 1'
        with subprocess.Popen(cli, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as guard:
            try:
                guard.stdin.write(f"""BEGIN ISOLATION LEVEL SERIALIZABLE;
                    SET LOCAL statement_timeout = '10s';
                    SET LOCAL idle_in_transaction_session_timeout = '30s';
                    DO $$ BEGIN {check_authority} END; $$;
                    SELECT 'locked';
                """)
                guard.stdin.flush()
                assert guard.stdout.readline().strip() == 'locked', table
                query(f"""BEGIN;
                    SET LOCAL lock_timeout = '250ms';
                    DO $$
                    BEGIN
                        {update};
                        RAISE EXCEPTION 'Revision update unexpectedly acquired the lock on {table}';
                    EXCEPTION WHEN lock_not_available THEN
                        NULL;
                    END;
                    $$;
                    ROLLBACK;""")
            finally:
                guard.communicate('COMMIT;\n', timeout=12)
        assert guard.returncode == 0, table
        assert query(f'BEGIN; {update} RETURNING revision; COMMIT;') == '2', table
        query(f"""BEGIN ISOLATION LEVEL SERIALIZABLE;
            DO $$
            BEGIN
                {check_authority}
                RAISE EXCEPTION 'Stale authority unexpectedly passed after revision change on {table}';
            EXCEPTION WHEN raise_exception THEN
                IF SQLERRM <> 'fixture_authority_denied' THEN
                    RAISE;
                END IF;
            END;
            $$;
            ROLLBACK;""")


def wait_for_server(server, query):
    for _ in range(70):
        if server.poll() is not None:
            raise RuntimeError('Disposable PostgreSQL failed to start.')
        try:
            if query('SELECT 1') == '1':
                break
        except AssertionError:
            pass
        time.sleep(.04)
    else:
        raise RuntimeError('Disposable PostgreSQL startup timed out.')
    assert query('SHOW listen_addresses') == ''
    assert query('SHOW unix_socket_permissions') == '0700'


def durable_rows(query):
    tables = query("""
        SELECT format('%I.%I', schemaname, tablename)
        FROM pg_tables
        WHERE schemaname IN ('fixture_access', 'cloud_queue', 'nimmee_billing', 'fixture_result')
        ORDER BY schemaname COLLATE "C", tablename COLLATE "C"
    """).splitlines()
    return {
        table: query(f'SELECT row_to_json(r)::text FROM {table} AS r ORDER BY (row_to_json(r)::text) COLLATE "C"')
        for table in tables
    }


def check(restart=False, automatic=False):
    variant = os.environ.get('NIMMEE_HOLD_VARIANT', 'baseline')
    if variant not in ('baseline', 'guarded'):
        raise ValueError('Unknown hold variant')
    if os.name != 'posix' or os.geteuid() == 0:
        raise RuntimeError('Run this disposable PostgreSQL fixture as an unprivileged POSIX user.')
    for tool in ('initdb', 'postgres', 'psql'):
        if not (BIN / tool).is_file():
            raise RuntimeError('Set PG_BINDIR to a verified PostgreSQL installation.')
    node = shutil.which('node')
    if not node:
        raise RuntimeError('Node 24 required for service integration.')
    with tempfile.TemporaryDirectory(prefix='nimmee-cloud-fixture-') as tmp:
        root = Path(tmp)
        data, sock = root / 'db', root / 's'
        sock.mkdir(mode=0o700)
        env = {'PATH': str(BIN) + os.pathsep + os.defpath, 'HOME': str(root), 'LANG': 'C', 'LC_ALL': 'C',
               'PGHOST': str(sock), 'PGPORT': '5432', 'PGDATABASE': 'postgres', 'PGUSER': 'test_admin', 'PGCLIENTENCODING': 'UTF8'}
        init = [str(BIN / 'initdb'), '-D', str(data), '--no-instructions', '-U', 'test_admin', '--auth-local=trust',
                '--auth-host=reject', '--locale=C', '--encoding=UTF8', '-c', 'shared_buffers=16MB', '-c', 'max_connections=8']
        if SHARE:
            init.extend(['-L', str(Path(SHARE).resolve())])
        subprocess.run(init, env=env, stdout=subprocess.DEVNULL, check=True, timeout=25)
        cmd = [str(BIN / 'postgres'), '-D', str(data), '-k', str(sock), '-c', 'listen_addresses=',
               '-c', 'shared_buffers=16MB', '-c', 'work_mem=1MB', '-c', 'max_connections=8', '-c', 'autovacuum=off',
               '-c', 'jit=off', '-c', 'unix_socket_permissions=0700', '-c', 'timezone=UTC', '-c', 'logging_collector=off']
        with (root / 'server.log').open('w') as log:
            server = subprocess.Popen(cmd, env=env, stderr=log, stdout=log)
            cli = [str(BIN / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1']
            def query(sql):
                p = subprocess.run(cli + ['-c', sql], env=env, capture_output=True, text=True, timeout=12)
                assert p.returncode == 0
                return p.stdout.strip()

            def restart_and_check_durable_rows():
                nonlocal server
                before = durable_rows(query)
                server.send_signal(signal.SIGTERM)
                if server.wait(timeout=12) != 0:
                    raise RuntimeError('Disposable PostgreSQL did not shut down cleanly.')
                server = subprocess.Popen(cmd, env=env, stderr=log, stdout=log)
                wait_for_server(server, query)
                after = durable_rows(query)
                assert before.keys() == after.keys(), 'Durable PostgreSQL table inventory changed across restart.'
                for table in before:
                    assert before[table] == after[table], f'Durable rows changed across restart in {table}.'
                print('Durable authority, queue, and billing rows matched across PostgreSQL restart', flush=True)

            try:
                wait_for_server(server, query)
                print('PostgreSQL', query('SHOW server_version'), 'private AF_UNIX socket; TCP disabled', flush=True)
                for path in (BILLING / '001_usage.sql', BILLING / '002_scheduler.sql', HERE.parent / 'cloud-occurrences' / 'queue.sql',
                             BILLING / '003_delivery.sql', BILLING / '004_history.sql'):
                    subprocess.run(cli + ['-f', str(path)], env=env, check=True, timeout=12)
                if variant == 'guarded':
                    prototype = HERE.parent / 'hold-identity-fixture' / 'prototype.sql'
                    subprocess.run(cli + ['-f', str(prototype)], env=env, check=True, timeout=12)
                query("""CREATE ROLE ledger_worker NOLOGIN NOSUPERUSER NOBYPASSRLS;
                    GRANT USAGE ON SCHEMA nimmee_billing,cloud_queue TO ledger_worker;
                    GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA nimmee_billing,cloud_queue TO ledger_worker;
                    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA nimmee_billing,cloud_queue TO ledger_worker;
                    REVOKE INSERT,UPDATE ON nimmee_billing.charge_binding,nimmee_billing.delivery_command FROM ledger_worker;
                    REVOKE EXECUTE ON FUNCTION nimmee_billing.bind_charge(nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.ident,
                        nimmee_billing.ident,nimmee_billing.amount),nimmee_billing.enqueue_delivery(uuid,bigint,bigint,timestamptz,timestamptz,timestamptz,
                        nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.ident,text) FROM ledger_worker;
                    CREATE ROLE queue_producer NOLOGIN NOSUPERUSER NOBYPASSRLS;
                    GRANT USAGE ON SCHEMA nimmee_billing,cloud_queue TO queue_producer;
                    GRANT SELECT,UPDATE(next_due) ON cloud_queue.routine TO queue_producer;
                    GRANT SELECT,INSERT,UPDATE(generation) ON cloud_queue.occurrence TO queue_producer;
                    GRANT SELECT,UPDATE(prepaid_held) ON nimmee_billing.wallet TO queue_producer;
                    GRANT SELECT ON nimmee_billing.usage_hold TO queue_producer;
                    GRANT SELECT,INSERT ON nimmee_billing.delivery_command TO queue_producer;
                    GRANT EXECUTE ON FUNCTION cloud_queue.scope_id(),nimmee_billing.require_context(),
                      cloud_queue.enqueue(uuid,bigint,bigint,timestamptz,timestamptz,timestamptz),
                      nimmee_billing.enqueue_delivery(uuid,bigint,bigint,timestamptz,timestamptz,timestamptz,
                        nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.ident,text) TO queue_producer;
                    CREATE ROLE receipt_verifier NOLOGIN NOSUPERUSER NOBYPASSRLS;
                    GRANT USAGE ON SCHEMA nimmee_billing TO receipt_verifier;
                    GRANT SELECT ON nimmee_billing.usage_hold,nimmee_billing.charge_binding TO receipt_verifier;
                    GRANT INSERT ON nimmee_billing.charge_binding TO receipt_verifier;
                    GRANT EXECUTE ON FUNCTION nimmee_billing.require_context(),nimmee_billing.tuple_key(text,text,text),
                      nimmee_billing.bind_charge(nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.ident,
                        nimmee_billing.ident,nimmee_billing.amount) TO receipt_verifier;
                    CREATE ROLE history_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
                    GRANT USAGE ON SCHEMA nimmee_billing,cloud_queue TO history_reader;
                    GRANT SELECT(workspace,id,owner_id,revision,grant_revision,enabled,authority_epoch) ON cloud_queue.routine TO history_reader;
                    GRANT EXECUTE ON FUNCTION cloud_queue.scope_id() TO history_reader;
                    GRANT EXECUTE ON FUNCTION nimmee_billing.run_history(uuid,bigint,uuid,integer,timestamptz) TO history_reader;""")
                assert query("""SELECT has_function_privilege('ledger_worker',p.oid,'EXECUTE'),
                    has_function_privilege('queue_producer',p.oid,'EXECUTE') FROM pg_proc p
                    JOIN pg_namespace n ON p.pronamespace=n.oid
                    WHERE n.nspname='nimmee_billing' AND p.proname='enqueue_delivery'""") == 'f|t'
                query(f"""INSERT INTO nimmee_billing.wallet(workspace_id) VALUES ('{A}'),('{B}');
                    INSERT INTO nimmee_billing.allowance(workspace_id,kind,id,starts_at,ends_at,included_limit)
                      SELECT workspace_id,x.k,x.i,x.s::timestamptz,x.e::timestamptz,100 FROM nimmee_billing.wallet CROSS JOIN
                        (VALUES ('week','w2','2027-02-01T00:00:00Z','2027-02-08T00:00:00Z'),
                                ('month','m2','2027-02-01T00:00:00Z','2027-03-01T00:00:00Z')) AS x(k,i,s,e);
                    INSERT INTO nimmee_billing.rate(workspace_id,route_id,revision,provider_id,starts_at,ends_at)
                      SELECT workspace_id,'r','v1','synthetic','2027-02-01T00:00:00Z','2027-03-01T00:00:00Z' FROM nimmee_billing.wallet;
                    INSERT INTO cloud_queue.routine(workspace,id,owner_id,revision,grant_revision,enabled,next_due) VALUES
                      ('{A}','{ROUTINE_A}','{OWNER_A}',1,1,true,'2027-02-01T00:00:00Z'),
                      ('{B}','{ROUTINE_B}','{OWNER_B}',1,1,true,'2027-02-01T00:00:00Z'),
                      ('{A}','{ROUTINE_C}','{OWNER_C}',1,1,true,'2027-02-01T00:00:00Z');""")
                subprocess.run(cli + ['-f', str(HERE / 'enrollment.sql')], env=env, check=True, timeout=12)
                query(f"""INSERT INTO fixture_access.member VALUES ('{A}','{OWNER_A}',1,true),('{B}','{OWNER_B}',1,true),
                      ('{A}','{OWNER_C}',1,true);
                    INSERT INTO fixture_access.device VALUES ('{A}','{OWNER_A}',1,1,true),
                      ('{A}','{OWNER_A}',2,1,true),('{B}','{OWNER_B}',1,1,true),('{A}','{OWNER_C}',1,1,true);""")
                subprocess.run(cli + ['-f', str(HERE / 'authority.sql')], env=env, check=True, timeout=12)
                subprocess.run(cli + ['-f', str(HERE / 'delegation.sql')], env=env, check=True, timeout=12)
                for name in ('outcome.sql', 'retry.sql', 'retry-admission.sql', 'retry-recovery.sql', 'retry-history.sql'):
                    subprocess.run(cli + ['-f', str(HERE / name)], env=env, check=True, timeout=12)
                test_env = {**env, 'NIMMEE_HOLD_VARIANT': variant, 'NIMMEE_DISPOSABLE': 'cloud-execution-fixture',
                            'PG_BINDIR': str(BIN)}
                if restart:
                    test_env['NIMMEE_PENDING_RESTART'] = '1'
                    if automatic:
                        test_env['NIMMEE_AUTOMATIC_RECOVERY'] = '1'
                test_cmd = [node, '--test', '--test-concurrency=1']
                subprocess.run(test_cmd + [str(HERE / 'postgres-integration.ts')], cwd=root, env=test_env,
                               check=True, timeout=160)
                if restart:
                    restart_and_check_durable_rows()
                    subprocess.run(test_cmd + [str(HERE / 'restart-integration.ts')], cwd=root, env=test_env,
                                   check=True, timeout=160)
                    restart_and_check_durable_rows()
                    subprocess.run(test_cmd + [str(HERE / 'retry-restart.ts')], cwd=root, env=test_env,
                                   check=True, timeout=160)
                    admission = test_cmd + [str(HERE / 'retry-admission-test.ts')]
                    subprocess.run(admission, cwd=root, env=test_env, check=True, timeout=160)
                    restart_and_check_durable_rows()
                    subprocess.run(admission, cwd=root, env={**test_env, 'NIMMEE_RETRY_REPLAY': '1'},
                                   check=True, timeout=160)
                    recovery = test_cmd + [str(HERE / 'retry-recovery-test.ts')]
                    subprocess.run(recovery, cwd=root, env=test_env, check=True, timeout=160)
                    restart_and_check_durable_rows()
                    subprocess.run(recovery, cwd=root, env={**test_env, 'NIMMEE_RETRY_SETTLED': '1'},
                                   check=True, timeout=160)
                    if automatic:
                        subprocess.run(test_cmd + [str(HERE / 'retry-pages.ts')], cwd=root, env=test_env,
                                       check=True, timeout=160)
                else:
                    check_delegation_locks(cli, env, query)
            finally:
                if server.poll() is None:
                    server.send_signal(signal.SIGINT)
                    try:
                        server.wait(timeout=6)
                    except subprocess.TimeoutExpired:
                        server.kill()
                        server.wait()


if __name__ == '__main__':
    check()
    check(restart=True)
    check(restart=True, automatic=True)
