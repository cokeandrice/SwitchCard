"""Cross-view checks for the information operators expect to survive a round trip."""
from helpers import ev


def test_domains_are_distinct_from_tokens_and_preserved_on_round_trip(page):
    data = ev(page, """() => {
        const r = current();
        r.template += '\\n! {{ROUTING_DOMAIN}}';
        r.values.ROUTING_DOMAIN = 'config-value';
        r.routingDomain = 'Cell East';
        const rows = r.switches = countedUpRows(r, [], 2).rows;
        rows[1].values.MGMT_IP = rows[0].values.MGMT_IP;
        rows[1].routingDomain = 'Cell West';
        rows[1].values.ROUTING_DOMAIN = 'override';
        const template = fleetCsvTemplate(r, 'none');
        const before = checkSwitchRows(r, rows).rows.map(x => x.text);
        const result = [switchRowsToCsv(r, rows), switchSnapshotCsv(r, rows)].map(doc => {
            const parsed = switchRowsFromCsv(r, doc.text);
            const checked = checkSwitchRows(r, parsed.rows);
            return [doc.columns.includes('[ROUTING_DOMAIN]'), parsed.errors, checked.rows.map(x => x.errors),
                parsed.rows.map(row => row.routingDomain), checked.rows.map(x => x.text).every((t, i) => t === before[i])];
        });
        const bad = switchRowsFromCsv(r, 'HOSTNAME,[ROUTING_DOMAIN]\\nSW-01,' + 'x'.repeat(65));
        return [result, template.text, bad.errors];
    }""")
    assert data[0][0] == [True, [], [[], []], [None, "Cell West"], True]
    assert data[0][1] == [True, [], [[], []], ["Cell East", "Cell West"], True]
    assert "[ROUTING_DOMAIN]" in data[1] and "Cell West" not in data[1] and "Cell East" not in data[1]
    assert data[2] and "domain" in data[2][0].lower()


def test_role_only_column_supports_grid_range_and_custom_port_address_template(page):
    data = ev(page, """() => {
        const r = current(); normalizePorts(r);
        r.roles.access += '\\n description {{LINE}} {{PORT_IP}}';
        r.ports.forEach(p => { if (p.role === 'access') p.role = 'unused'; });
        r.switches = countedUpRows(r, [], 2).rows;
        r.switches.forEach((row, i) => {
            row.ports = { [r.ports[2].name]: {role:'access', vlan:'20', ip:'198.51.100.' + (i + 1)} };
            row.values.LINE = 'Alpha';
        });
        renderAll(); showView('switches');
        const plan = csvPastePlan(r, 'North\\nSouth', r.switches[0].id, 'LINE');
        const labels = fleetCsvTemplate(r, 'all').columns;
        return [plan.errors, plan.rows.map(x => x.values.LINE), labels.includes('LINE'),
            labels.includes(r.ports[2].name + ' ip'), r.switches[0].values.LINE];
    }""")
    assert data == [[], ["North", "South"], True, True, "Alpha"]


def test_resolved_trunks_survive_new_defaults_and_sparse_edits_keep_following(page):
    data = ev(page, """() => {
        const r = current(); normalizePorts(r);
        const p = r.ports[0];
        Object.assign(p, {role:'trunk', nativeVlan:'20', allowedVlans:'20,100'});
        const rows = r.switches = countedUpRows(r, [], 2).rows;
        rows[1].ports = { [p.name]: {allowedVlans:'20,30,100', omitNativeVlan:true} };
        const texts = rs => checkSwitchRows(r, rs).rows.map(x => x.text);
        const old = texts(rows), doc = switchSnapshotCsv(r, rows), sparse = switchRowsToCsv(r, rows);
        const before = JSON.stringify(rows);
        p.nativeVlan = '50'; p.allowedVlans = '50,100';
        const effective = switchRowsFromCsv(r, doc.text);
        const edit = switchRowsFromCsv(r, sparse.text);
        const [a, b] = texts(edit.rows);
        return [effective.errors, edit.errors, JSON.stringify(texts(effective.rows)) === JSON.stringify(old),
            a.includes('trunk native vlan 50') && a.includes('trunk allowed vlan 50,100'),
            !b.includes('trunk native vlan') && b.includes('trunk allowed vlan 20,30,100'),
            JSON.stringify(rows) === before];
    }""")
    assert data == [[], [], True, True, True, True]


def test_trunk_schedule_targets_one_switch_and_rejects_conflicts(page):
    data = ev(page, r"""() => {
        const r = current(); normalizePorts(r);
        const rows = r.switches = countedUpRows(r, [], 2).rows;
        const csv = 'HOSTNAME,INTERFACE,ROLE,NATIVE_VLAN,ALLOWED_VLANS\n' + rows[0].values.HOSTNAME + ',Gi1/1,';
        const pass = portSchedulePlan(r, csv + 'trunk,20,"20,100"');
        const bad = ['access,20,100', 'trunk,9020,100', 'trunk,100,abc', 'trunk,20,"20,100\nend"']
            .map(t => portSchedulePlan(r, csv + t).errors.length > 0);
        if (pass.errors.length) return pass.errors;
        const cells = switchRowRecipe(r, pass.rows[0]).rr.ports[0];
        const schedule = portScheduleCsv(r, pass.rows);
        const replay = portSchedulePlan(r, schedule.text);
        return [cells.nativeVlan, cells.allowedVlans, pass.rows[1].ports, bad, replay.errors,
            replay.rows[0].ports, pass.rows[0].ports, fleetCsvTemplate(r, 'complete').columns];
    }""")
    assert data[:5] == ["20", "20,100", {}, [True] * 4, []]
    assert data[5] == data[6]
    assert "GigabitEthernet1/1 native_vlan" in data[7]
    assert "GigabitEthernet1/1 allowed_vlans" in data[7]
