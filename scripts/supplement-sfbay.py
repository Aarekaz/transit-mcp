"""Apply the seven reviewed January 2027 timetables before GTFS validation.

The sha1 values identify individual 511 operator publications in mtc_feed_versions.txt.
The original and derived ZIPs are independently SHA-256 checked by the build.
See docs/january-service.md for agency sources and applicability.
"""
import csv
import io
import json
import shutil
import sys
import zipfile
from datetime import datetime, timedelta

WEEKDAYS = (4, 5, 6, 7)
# December 30 publication. The weekend service already exists, but omits
# three published holidays and permits boarding the campers-only outbound.
FERRY_VERSION = '86c23ae14cd47b8004d1b43ea15b2a89244fd37b'
FERRY_HOLIDAYS = ('20270101', '20270118', '20270215')
# 511 agency version, then service_id -> (January days, original trip count).
REVIEWED = {
    'AF': ('065bc621341d9031c94b64f82bd8f7f16ffab7ef', {'77688': ((1, 2, 3), 8)}),
    'EE': ('8a7d48a208accae3029995536982fc8e4efab58d', {'80971': (WEEKDAYS, 16)}),
    'EM': ('bfb580297174dcccca62cc554ea7ed42b85813d6', {
        '81981': ((2,), 44), '81982': ((3,), 31), '77154': (WEEKDAYS, 68), '81983': (WEEKDAYS, 65)}),
    'GP': ('ae306ed7ebacca85810ee63100cabc145c419d52', {'80974': ((1, 2, 3), 71), '80973': (WEEKDAYS, 32)}),
    'TF': ('79b7b2503c919b0554e4dfb7640971b76d65e594', {'77566': ((2, 3), 26), '77567': (WEEKDAYS, 28)}),
    'VC': ('494d8643b64bd4b91e4ed9a914b436957e8cf235', {'72877': ((2,), 101), '82703': (WEEKDAYS, 158)}),
    'VN': ('29e832c66bb8a2e080d8d082ec3b67cd251fda85', {
        '73048': ((2,), 176), '73049': ((3,), 52), '83597': ((4, 5, 7), 284), '73047': ((6,), 283)}),
}
# Isolate changed rides from the original calendar. Unchanged trips keep their
# IDs for realtime matching and just gain explicit calendar_dates entries.
CLONE = {'AF:77688', 'GP:80973', 'TF:77566', 'TF:77567', 'VN:83597', 'VN:73047'}


def selected(versions, calendars, exceptions):
    active = {op for op, (version, _) in REVIEWED.items() if versions.get(op) == version}
    removed = set()
    for row in exceptions:
        if '20270101' <= row['date'] <= '20270107':
            op = row['service_id'].split(':')[0]
            # Emery Go-Round explicitly removes all service on New Year's Day.
            if op == 'EM' and row['date'] == '20270101' and row['exception_type'] == '2':
                removed.add((row['service_id'], row['date']))
            else:
                active.discard(op)
    for row in calendars:
        op = row['service_id'].split(':')[0]
        if op not in active:
            continue
        for day, weekday in enumerate(('friday','saturday','sunday','monday','tuesday','wednesday','thursday'), 1):
            date = f'2027010{day}'
            if (row['start_date'] <= date <= row['end_date'] and row.get(weekday) == '1'
                    and (row['service_id'], date) not in removed):
                active.discard(op)
    return active


def include(trip):
    return trip['trip_id'] != 'AF:2316' and trip['route_id'] not in ('VN:ACTAM', 'VN:ACTPM')


def retime(trip_id, calls):
    calls.sort(key=lambda call: int(call['stop_sequence']))
    if trip_id.startswith('VN:'):
        # The route 29 map marks the two intermediate stops as drop-off only
        # on northbound weekday afternoon express runs.
        express = '-29-A-IB-' in trip_id and calls[0]['departure_time'] >= '15:35:00'
        for call in calls:
            # Do not copy non-monotonic, unused shape distances to new trips.
            call['shape_dist_traveled'] = ''
            if express and call['stop_id'] in ('89265', '89387'):
                call['pickup_type'] = '1'
    if trip_id.startswith('TF:'):
        if len(calls) != 2:
            raise ValueError('Unexpected ferry stop pattern')
        depart = '20:05:00' if trip_id == 'TF:2627' else calls[0]['departure_time']
        arrival = datetime.strptime(depart, '%H:%M:%S') + timedelta(minutes=8)
        for call, time in zip(calls, (depart, arrival.strftime('%H:%M:%S'))):
            call['arrival_time'] = call['departure_time'] = time
    if trip_id.startswith('GP:Weekday-InboundToStow-'):
        for call in calls:
            if 1 <= int(call['stop_sequence']) <= 8:
                for field in ('arrival_time', 'departure_time'):
                    time = datetime.strptime(call[field], '%H:%M:%S') - timedelta(minutes=1)
                    call[field] = time.strftime('%H:%M:%S')


def rows(feed, name):
    with io.TextIOWrapper(feed.open(name), encoding='utf-8-sig', newline='') as source:
        yield from csv.DictReader(source)


def repair(source, output, start='20270101'):
    with zipfile.ZipFile(source) as feed:
        versions = {row['agency_id']: row['sha1'] for row in rows(feed, 'mtc_feed_versions.txt')}
        ops = selected(versions, rows(feed, 'calendar.txt'), rows(feed, 'calendar_dates.txt')) if start <= '20270107' else set()
        ferry = versions.get('AF') == FERRY_VERSION and start <= '20270331'
        if not ops and not ferry:
            return []
        services = {op + ':' + key: spec for op in sorted(ops) for key, spec in REVIEWED[op][1].items()}
        trips, calls = [], {}
        counts = dict.fromkeys(services, 0)
        ferry_trips = set()
        for trip in rows(feed, 'trips.txt'):
            service = trip['service_id']
            if ferry and service == 'AF:83940':
                ferry_trips.add(trip['trip_id'])
            if service not in services:
                continue
            counts[service] += 1
            if service in CLONE and include(trip):
                trip_id = trip['trip_id']
                calls[trip_id] = []
                trips.append(dict(trip, service_id=service + '-J27', trip_id=trip_id + '-J27', block_id=''))
        dates = []
        if ferry:
            if len(ferry_trips) != 8 or 'AF:2320' not in ferry_trips:
                raise ValueError('Unreviewed Angel Island weekend trip set')
            existing = {r['date'] for r in rows(feed, 'calendar_dates.txt') if r['service_id'].startswith('AF:')}
            dates.extend(dict(service_id='AF:83940', date=date, exception_type='1')
                         for date in FERRY_HOLIDAYS if date not in existing)
            ops.add('AF')
        for service, (days, count) in services.items():
            if counts[service] != count:
                raise ValueError('Unreviewed trip set for ' + service)
            for day in days:
                dates.append(dict(service_id=service + ('-J27' if service in CLONE else ''),
                                  date=f'2027010{day}', exception_type='1'))
        if calls:
            with io.TextIOWrapper(feed.open('stop_times.txt'), encoding='utf-8-sig', newline='') as source_rows:
                reader = csv.reader(source_rows)
                columns = next(reader)
                pos = columns.index('trip_id')
                for row in reader:
                    if row and row[pos] in calls:
                        calls[row[pos]].append(dict(zip(columns, row)))
        times = []
        for trip_id, stops in calls.items():
            if len(stops) < 2:
                raise ValueError('Incomplete trip ' + trip_id)
            retime(trip_id, stops)
            times.extend(dict(call, trip_id=trip_id + '-J27') for call in stops)
        additions = {'trips.txt': trips, 'stop_times.txt': times, 'calendar_dates.txt': dates}
        with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=1) as target:
            for member in feed.infolist():
                name = member.filename
                info = zipfile.ZipInfo(name, member.date_time)
                info.compress_type = zipfile.ZIP_DEFLATED
                with feed.open(member) as original, target.open(info, 'w') as dest:
                    # Only this version uses these exact ASCII rows and column
                    # order. Preserve the bytes and IDs of all public sailings.
                    restricted = {'trips.txt': b'AF:Tib-AIF,AF:83940,AF:2320,',
                                  'stop_times.txt': b'AF:2320,'}.get(name) if ferry else None
                    if not additions.get(name) and not restricted:
                        shutil.copyfileobj(original, dest)
                        continue
                    header = original.readline()
                    dest.write(header)
                    end = b''
                    skipped = 0
                    for chunk in original if restricted else iter(lambda: original.read(1 << 20), b''):
                        if restricted and (chunk.startswith(restricted) or chunk.rstrip(b'\r\n') == restricted[:-1]):
                            skipped += 1
                            continue
                        dest.write(chunk)
                        end = chunk[-1:]
                    if restricted and skipped != (1 if name == 'trips.txt' else 2):
                        raise ValueError('Unexpected restricted ferry rows in ' + name)
                    if end != b'\n':
                        dest.write(b'\n')
                    columns = next(csv.reader([header.decode('utf-8-sig')]))
                    extra = io.StringIO()
                    csv.DictWriter(extra, columns, lineterminator='\n').writerows(additions[name])
                    dest.write(extra.getvalue().encode())
        return sorted(ops)


if __name__ == '__main__':
    operators = repair(sys.argv[1], sys.argv[2], sys.argv[3])
    with zipfile.ZipFile(sys.argv[1]) as feed:
        ferry = 'AF' in operators and any(row['agency_id'] == 'AF' and row['sha1'] == FERRY_VERSION
                                          for row in rows(feed, 'mtc_feed_versions.txt'))
    print(json.dumps({'operators': operators, 'ferry': ferry}))
