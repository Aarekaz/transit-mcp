"""Exercise the dated 511 repair rules, including the native-feed handoff."""
import csv
import importlib.util
import io
import unittest
from unittest.mock import patch
import zipfile
from pathlib import Path

path = Path(__file__).resolve().parents[1] / 'scripts/supplement-sfbay.py'
spec = importlib.util.spec_from_file_location('supplement', path)
sf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sf)


class CalendarRepair(unittest.TestCase):
    def test_changed_feed_and_native_exceptions_take_precedence(self):
        version = sf.REVIEWED['EE'][0]
        self.assertEqual(sf.selected({'EE': version}, [], []), {'EE'})
        self.assertFalse(sf.selected({'EE': 'new'}, [], []))
        self.assertFalse(sf.selected({'EE': version}, [{'service_id': 'EE:123', 'end_date': '20270201',
                                                        'start_date': '20270101', 'monday': '1'}], []))
        for kind in ('1', '2'):
            self.assertFalse(sf.selected({'EE': version}, [], [
                {'service_id': 'EE:80971', 'date': '20270104', 'exception_type': kind}]))

    def test_preserves_existing_data_and_applies_only_reviewed_dates(self):
        source, result = io.BytesIO(), io.BytesIO()
        with zipfile.ZipFile(source, 'w') as feed:
            feed.writestr('mtc_feed_versions.txt', 'agency_id,sha1\nEE,' + sf.REVIEWED['EE'][0] + '\n')
            feed.writestr('calendar.txt', 'service_id,start_date,end_date\nEE:80971,20260101,20261231\n')
            feed.writestr('calendar_dates.txt', 'service_id,date,exception_type\nEE:80971,20261225,2\n')
            feed.writestr('trips.txt', 'trip_id,route_id,service_id\n' +
                          ''.join(f'EE:{n},EE:EmExp,EE:80971\n' for n in range(16)))
            feed.writestr('stop_times.txt', 'trip_id,stop_sequence,arrival_time,departure_time\n')
            feed.writestr('stops.txt', 'unchanged')
        self.assertEqual(sf.repair(source, result), ['EE'])
        with zipfile.ZipFile(result) as repaired:
            self.assertEqual(repaired.read('stops.txt'), b'unchanged')
            rows = list(csv.reader(io.StringIO(repaired.read('calendar_dates.txt').decode())))
            self.assertEqual(rows[1], ['EE:80971', '20261225', '2'])
            self.assertEqual([r[1] for r in rows[2:]], ['20270104','20270105','20270106','20270107'])
            self.assertTrue(all(r[2] == '1' for r in rows[2:]))

    def test_emery_holiday_removal_does_not_mask_new_weekday_service(self):
        versions = {'EM': sf.REVIEWED['EM'][0]}
        exception = [{'service_id': 'EM:77154', 'date': '20270101', 'exception_type': '2'}]
        days = [{'service_id': 'EM:77154', 'start_date': '20260101', 'end_date': '20270101', 'friday': '1'}]
        self.assertEqual(sf.selected(versions, days, exception), {'EM'})
        days.append({'service_id': 'EM:new', 'start_date': '20270104', 'end_date': '20270104', 'monday': '1'})
        self.assertFalse(sf.selected(versions, days, exception))

    def test_retimes_only_new_trips_and_keeps_boarding_limits(self):
        source, result = io.BytesIO(), io.BytesIO()
        trips = [
            ('TF:2627', 'TF:TISF', 'TF:77566'), ('GP:Weekday-InboundToStow-000300', 'GP:GGPS', 'GP:80973'),
            ('AF:2316', 'AF:Tib-AIF', 'AF:77688'), ('AF:1319', 'AF:Tib-AIF', 'AF:77688'),
            ('VN:R-WeR-We-29-A-IB-1535-786d249', 'VN:29', 'VN:73047'), ('VN:123', 'VN:ACTAM', 'VN:73047'),
        ]
        rules = {'TF': ('tf', {'77566': ((2, 3), 1)}), 'GP': ('gp', {'80973': ((4,), 1)}),
                 'AF': ('af', {'77688': ((1,), 2)}), 'VN': ('vn', {'73047': ((6,), 2)})}
        original = ''.join(f'{trip},{stop},{seq},{time},{time},0,0.0\n' for trip, _, _ in trips
                           for stop, seq, time in [('first', 0, '20:00:00'), ('89265', 1, '20:20:00')])
        with zipfile.ZipFile(source, 'w') as feed:
            feed.writestr('mtc_feed_versions.txt', 'agency_id,sha1\nTF,tf\nGP,gp\nVN,vn\nAF,af\n')
            feed.writestr('calendar.txt', 'service_id,start_date,end_date\n')
            feed.writestr('calendar_dates.txt', 'service_id,date,exception_type\n')
            feed.writestr('trips.txt', 'trip_id,route_id,service_id,block_id\n' +
                          ''.join(','.join(row) + ',block\n' for row in trips))
            feed.writestr('stop_times.txt', 'trip_id,stop_id,stop_sequence,arrival_time,departure_time,pickup_type,shape_dist_traveled\n' + original)
        with patch.object(sf, 'REVIEWED', rules):
            self.assertEqual(sf.repair(source, result), ['AF', 'GP', 'TF', 'VN'])
        with zipfile.ZipFile(result) as repaired:
            text = repaired.read('stop_times.txt').decode()
            self.assertIn(original, text)
            rows = list(csv.DictReader(io.StringIO(text)))
            additions = [r for r in rows if r['trip_id'].endswith('-J27')]
            self.assertEqual(len(additions), 8)
            self.assertEqual([r['departure_time'] for r in additions[:4]], ['20:05:00','20:13:00','20:00:00','20:19:00'])
            self.assertEqual(additions[4]['trip_id'], 'AF:1319-J27')
            self.assertEqual(additions[7]['pickup_type'], '1')

    def test_new_ferry_publication_keeps_native_weekends_and_repairs_only_reviewed_exceptions(self):
        def archive(version, exceptions=''):
            source = io.BytesIO()
            with zipfile.ZipFile(source, 'w') as feed:
                feed.writestr('mtc_feed_versions.txt', 'agency_id,sha1\nAF,' + version + '\n')
                feed.writestr('calendar.txt', 'service_id,saturday,sunday,start_date,end_date\nAF:83940,1,1,20270101,20270331\n')
                feed.writestr('calendar_dates.txt', 'service_id,date,exception_type\n' + exceptions)
                feed.writestr('trips.txt', 'route_id,service_id,trip_id\n' +
                              ''.join(f'AF:Tib-AIF,AF:83940,AF:{n}\n' for n in (*range(2317,2321), *range(1320,1324))))
                feed.writestr('stop_times.txt', 'trip_id,stop_id,stop_sequence,departure_time\n' +
                              'AF:2320,AF:TBF,0,15:00:00\nAF:2320,AF:AIF,1,15:15:00\nAF:1323,AF:AIF,0,15:20:00\n')
            return source

        version = '86c23ae14cd47b8004d1b43ea15b2a89244fd37b'
        self.assertEqual(sf.repair(archive('subsequent'), io.BytesIO()), [])
        for exception in ['', 'AF:83940,20270101,2\n', 'AF:83940,20270101,1\n']:
            output = io.BytesIO()
            self.assertEqual(sf.repair(archive(version, exception), output), ['AF'])
            with zipfile.ZipFile(output) as result:
                dates = result.read('calendar_dates.txt').decode()
                self.assertEqual(dates.count('20270101'), 1)
                self.assertIn(exception or 'AF:83940,20270101,1', dates)
                for holiday in ['20270118', '20270215']:
                    self.assertIn('AF:83940,' + holiday + ',1', dates)
                self.assertNotIn('20270102', dates)
                self.assertNotIn('20270103', dates)
                self.assertEqual(result.read('trips.txt').count(b'AF:83940'), 7)
                self.assertNotIn(b'AF:2320', result.read('stop_times.txt'))
                self.assertIn(b'AF:1323,AF:AIF,0,15:20:00', result.read('stop_times.txt'))

    def test_restricted_trips_and_holiday_uncertainty(self):
        self.assertFalse(sf.include({'route_id': 'AF:Tib-AIF', 'trip_id': 'AF:2316'}))
        self.assertTrue(sf.include({'route_id': 'AF:Tib-AIF', 'trip_id': 'AF:1319'}))
        self.assertFalse(sf.include({'route_id': 'VN:ACTAM', 'trip_id': 'VN:123'}))
        self.assertFalse(any(1 in days for days, count in sf.REVIEWED['TF'][1].values()))


if __name__ == '__main__':
    unittest.main()
