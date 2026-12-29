import json


def start_history(query, tenant, routine, now):
    query("""CREATE ROLE history_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
        GRANT USAGE ON SCHEMA nimmee_billing TO history_reader;
        GRANT EXECUTE ON FUNCTION nimmee_billing.run_history(uuid,bigint,uuid,integer,timestamptz)
          TO history_reader""")
    owner = query(f"SELECT owner_id FROM cloud_queue.routine WHERE workspace='{tenant}' AND id='{routine}'")
    foreign = "aaaaaaaa-0000-4000-8000-000000000099"

    def page(cursor=None, size=50, epoch=1, workspace=tenant, principal=owner, mode="READ ONLY", deny=False):
        after = f"'{cursor}'" if cursor else "NULL"
        raw = query(f"""BEGIN ISOLATION LEVEL SERIALIZABLE {mode};
            SET LOCAL ROLE history_reader;
            SET LOCAL nimmee.workspace_id='{workspace}';
            SET LOCAL nimmee.owner_id='{principal}';
            SELECT nimmee_billing.run_history('{routine}',{epoch},{after},{size},'{now}');
            COMMIT;""", "history_unavailable" if deny else None)
        if not deny:
            return json.loads(raw)

    for table in ("delivery_command", "usage_hold", "settlement"):
        query(f"SET ROLE history_reader; SELECT * FROM nimmee_billing.{table}", "42501")
    for size in (0, 51, "NULL"):
        page(size=size, deny=True)
    page(mode="READ WRITE", deny=True)
    page(principal="", deny=True)
    page(principal=foreign, deny=True)
    page(workspace=foreign, deny=True)
    page(cursor=foreign, deny=True)
    page(epoch=2, deny=True)
    assert page() == {"rows": [], "next": None}
    print("PASS history scope, reader isolation and limits", flush=True)
    return page


def single(page, job, status):
    expected = dict(run=job, status=status, due="2027-01-31T23:59:30.000000Z")
    actual = page()
    assert actual == dict(rows=[expected], next=None), actual
    return expected


def pagination(page, latest, earlier):
    row = dict(run=latest, status="queued", due="2027-02-01T00:00:00.000000Z")
    assert page() == dict(rows=[row, earlier], next=None)
    assert page(size=1) == dict(rows=[row], next=latest)
    assert page(cursor=latest, size=1) == dict(rows=[earlier], next=None)
    assert page(cursor=earlier["run"]) == dict(rows=[], next=None)
    print("PASS history durable states, settlement and bounded pagination", flush=True)
