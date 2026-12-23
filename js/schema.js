// GTFS Schedule reference: files, fields and enumerations (https://gtfs.org/documentation/schedule/reference/).
(function (root) {
  const GT = root.GT || (root.GT = {});

  const colorText = 'Six hex digits, without #.';

  // Per file: title, required columns and a short description per field.
  GT.SCHEMA = {
    'agency.txt': {
      title: 'Transit agencies',
      required: ['agency_name', 'agency_url', 'agency_timezone'],
      fields: {
        agency_id: 'Identifies the agency. Needed when the feed has more than one.',
        agency_name: 'Full name of the agency.',
        agency_url: 'Website of the agency.',
        agency_timezone: 'Time zone of all times in stop_times.txt.',
        agency_lang: 'Main language of the agency.',
        agency_phone: 'Phone number.',
        agency_fare_url: 'Page where tickets can be bought.',
        agency_email: 'Customer service address.',
        cemv_support: 'Contactless bank card accepted: 0/empty unknown, 1 yes, 2 no.',
      },
    },
    'stops.txt': {
      title: 'Stops, stations and entrances',
      required: ['stop_id'],
      fields: {
        stop_id: 'Identifies the stop, station, entrance, node or boarding area.',
        stop_code: 'Short code shown to riders.',
        stop_name: 'Name of the location.',
        tts_stop_name: 'Name written out for text-to-speech.',
        stop_desc: 'Description.',
        stop_lat: 'Latitude (WGS84).',
        stop_lon: 'Longitude (WGS84).',
        zone_id: 'Fare zone.',
        stop_url: 'Web page about the stop.',
        location_type: '0/empty stop or platform, 1 station, 2 entrance or exit, 3 generic node, 4 boarding area.',
        parent_station: 'The station (or, for a boarding area, the platform) this location belongs to.',
        stop_timezone: 'Time zone of the stop, when it differs from the agency. Does not change how times are read.',
        wheelchair_boarding: '0/empty unknown (or as the parent station), 1 possible, 2 not possible.',
        level_id: 'Level in levels.txt.',
        platform_code: 'Platform number or letter.',
        stop_access: 'How the stop is reached from the street: 0 only through the station, 1 directly.',
      },
    },
    'routes.txt': {
      title: 'Routes',
      required: ['route_id', 'route_type'],
      fields: {
        route_id: 'Identifies the route.',
        agency_id: 'Agency that runs the route.',
        route_short_name: 'Line number or short name.',
        route_long_name: 'Full name.',
        route_desc: 'Description.',
        route_type: 'Mode: 0 tram, 1 metro, 2 rail, 3 bus, 4 ferry, 5 cable tram, 6 aerial lift, 7 funicular, 11 trolleybus, 12 monorail; or an extended type (100–1702).',
        route_url: 'Web page about the route.',
        route_color: 'Route colour. ' + colorText,
        route_text_color: 'Text colour on route_color. ' + colorText,
        route_sort_order: 'Order in which to show the routes.',
        continuous_pickup: 'Boarding between stops: 0 yes, 1/empty no, 2 phone the agency, 3 ask the driver.',
        continuous_drop_off: 'Alighting between stops: 0 yes, 1/empty no, 2 phone the agency, 3 ask the driver.',
        network_id: 'Group of routes, for fares.',
      },
    },
    'trips.txt': {
      title: 'Trips',
      required: ['route_id', 'service_id', 'trip_id'],
      fields: {
        route_id: 'Route of the trip.',
        service_id: 'Set of dates on which the trip runs.',
        trip_id: 'Identifies the trip.',
        trip_headsign: 'Destination shown to riders.',
        trip_short_name: 'Public trip number, such as a train number.',
        direction_id: '0 or 1: the two directions of a route.',
        block_id: 'Trips with the same block are run by the same vehicle; riders can stay on board.',
        shape_id: 'Path of the vehicle in shapes.txt.',
        wheelchair_accessible: '0/empty unknown, 1 yes, 2 no.',
        bikes_allowed: '0/empty unknown, 1 yes, 2 no.',
        cars_allowed: '0/empty unknown, 1 yes, 2 no.',
      },
    },
    'stop_times.txt': {
      title: 'Times at stops',
      required: ['trip_id', 'stop_sequence'],
      fields: {
        trip_id: 'Trip.',
        arrival_time: 'Arrival, HH:MM:SS counted from noon minus 12 h on the service day; may be past 24:00.',
        departure_time: 'Departure, in the same way. Empty times are interpolated.',
        stop_id: 'Stop.',
        location_group_id: 'Group of stops for on-demand service (GTFS-Flex).',
        location_id: 'Zone in locations.geojson for on-demand service (GTFS-Flex).',
        stop_sequence: 'Order of the stops; increasing, not necessarily consecutive.',
        stop_headsign: 'Destination shown from this stop on, when it differs from the trip.',
        start_pickup_drop_off_window: 'Start of the on-demand service window.',
        end_pickup_drop_off_window: 'End of the on-demand service window.',
        pickup_type: '0/empty regular, 1 no boarding, 2 phone the agency, 3 ask the driver.',
        drop_off_type: '0/empty regular, 1 no alighting, 2 phone the agency, 3 ask the driver.',
        continuous_pickup: 'Boarding between this stop and the next.',
        continuous_drop_off: 'Alighting between this stop and the next.',
        shape_dist_traveled: 'Distance along the shape, in the unit used in shapes.txt.',
        timepoint: '0 approximate time, 1/empty exact time.',
      },
    },
    'calendar.txt': {
      title: 'Weekly service',
      required: ['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'],
      fields: {
        service_id: 'Identifies the set of dates.',
        monday: '1 when the service runs on Mondays in the period.',
        tuesday: '1 when the service runs on Tuesdays in the period.',
        wednesday: '1 when the service runs on Wednesdays in the period.',
        thursday: '1 when the service runs on Thursdays in the period.',
        friday: '1 when the service runs on Fridays in the period.',
        saturday: '1 when the service runs on Saturdays in the period.',
        sunday: '1 when the service runs on Sundays in the period.',
        start_date: 'First day, YYYYMMDD.',
        end_date: 'Last day (included), YYYYMMDD.',
      },
    },
    'calendar_dates.txt': {
      title: 'Service exceptions or dates',
      required: ['service_id', 'date', 'exception_type'],
      fields: {
        service_id: 'Service.',
        date: 'Day, YYYYMMDD.',
        exception_type: '1 service added on this day, 2 service removed.',
      },
    },
    'shapes.txt': {
      title: 'Vehicle paths',
      required: ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence'],
      fields: {
        shape_id: 'Identifies the shape.',
        shape_pt_lat: 'Latitude of the point.',
        shape_pt_lon: 'Longitude of the point.',
        shape_pt_sequence: 'Order of the points.',
        shape_dist_traveled: 'Distance from the first point.',
      },
    },
    'frequencies.txt': {
      title: 'Headway-based service',
      required: ['trip_id', 'start_time', 'end_time', 'headway_secs'],
      fields: {
        trip_id: 'Trip that is repeated.',
        start_time: 'First departure from the first stop.',
        end_time: 'End of this headway; no departure at or after it.',
        headway_secs: 'Seconds between departures.',
        exact_times: '0/empty departures are approximate, 1 they follow the schedule exactly.',
      },
    },
    'transfers.txt': {
      title: 'Transfers',
      required: ['transfer_type'],
      fields: {
        from_stop_id: 'Stop or station where the connection begins.',
        to_stop_id: 'Stop or station where it ends.',
        from_route_id: 'Arriving route.',
        to_route_id: 'Departing route.',
        from_trip_id: 'Arriving trip.',
        to_trip_id: 'Departing trip.',
        transfer_type: '0/empty recommended, 1 timed, 2 needs min_transfer_time, 3 not possible, 4 stay on board, 5 get off and board again.',
        min_transfer_time: 'Seconds needed.',
      },
    },
    'feed_info.txt': {
      title: 'About the feed',
      required: ['feed_publisher_name', 'feed_publisher_url', 'feed_lang'],
      fields: {
        feed_publisher_name: 'Organisation that publishes the feed.',
        feed_publisher_url: 'Its website.',
        feed_lang: 'Language of the text in the feed.',
        default_lang: 'Language to use when the rider’s is unknown.',
        feed_start_date: 'First day with complete schedule data.',
        feed_end_date: 'Last day with complete schedule data.',
        feed_version: 'Version of the feed.',
        feed_contact_email: 'Technical contact.',
        feed_contact_url: 'Technical contact page.',
      },
    },
    'pathways.txt': { title: 'Paths inside stations', required: ['pathway_id', 'from_stop_id', 'to_stop_id', 'pathway_mode', 'is_bidirectional'], fields: { pathway_mode: '1 walkway, 2 stairs, 3 moving sidewalk, 4 escalator, 5 elevator, 6 fare gate, 7 exit gate.' } },
    'levels.txt': { title: 'Levels inside stations', required: ['level_id', 'level_index'], fields: {} },
    'fare_attributes.txt': { title: 'Fares (v1)', required: ['fare_id', 'price', 'currency_type', 'payment_method'], fields: {} },
    'fare_rules.txt': { title: 'Fare rules (v1)', required: ['fare_id'], fields: {} },
    'timeframes.txt': { title: 'Fare time frames', required: ['timeframe_group_id', 'service_id'], fields: {} },
    'rider_categories.txt': { title: 'Rider categories', required: ['rider_category_id', 'rider_category_name'], fields: {} },
    'fare_media.txt': { title: 'Fare media', required: ['fare_media_id', 'fare_media_type'], fields: {} },
    'fare_products.txt': { title: 'Fare products', required: ['fare_product_id', 'amount', 'currency'], fields: {} },
    'fare_leg_rules.txt': { title: 'Fare rules per leg', required: ['fare_product_id'], fields: {} },
    'fare_leg_join_rules.txt': { title: 'Rules for joining legs', required: ['from_network_id', 'to_network_id'], fields: {} },
    'fare_transfer_rules.txt': { title: 'Fare rules for transfers', required: ['fare_transfer_type'], fields: {} },
    'areas.txt': { title: 'Fare areas', required: ['area_id'], fields: {} },
    'stop_areas.txt': { title: 'Stops per fare area', required: ['area_id', 'stop_id'], fields: {} },
    'networks.txt': { title: 'Networks', required: ['network_id'], fields: {} },
    'route_networks.txt': { title: 'Routes per network', required: ['network_id', 'route_id'], fields: {} },
    'location_groups.txt': { title: 'Stop groups (Flex)', required: ['location_group_id'], fields: {} },
    'location_group_stops.txt': { title: 'Stops per group (Flex)', required: ['location_group_id', 'stop_id'], fields: {} },
    'locations.geojson': { title: 'On-demand zones (Flex)', required: [], fields: {} },
    'booking_rules.txt': { title: 'Booking rules (Flex)', required: ['booking_rule_id', 'booking_type'], fields: {} },
    'translations.txt': { title: 'Translations', required: ['table_name', 'field_name', 'language', 'translation'], fields: {} },
    'attributions.txt': { title: 'Attributions', required: ['organization_name'], fields: {} },
  };

  // Modes. The viewer groups the extended route types under these.
  GT.MODES = {
    tram: { label: 'Tram', color: '#d1342b' },
    metro: { label: 'Metro', color: '#7a3fc4' },
    rail: { label: 'Rail', color: '#c98a00' },
    bus: { label: 'Bus', color: '#1f6fd1' },
    trolleybus: { label: 'Trolleybus', color: '#2f8f3a' },
    coach: { label: 'Coach', color: '#0b7f9c' },
    ferry: { label: 'Ferry', color: '#0f8f86' },
    lift: { label: 'Lift or funicular', color: '#a0522d' },
    air: { label: 'Air', color: '#5b6b8c' },
    taxi: { label: 'Taxi', color: '#8a6d00' },
    other: { label: 'Other', color: '#666666' },
  };

  const BASIC = {
    0: ['tram', 'Tram'],
    1: ['metro', 'Metro'],
    2: ['rail', 'Rail'],
    3: ['bus', 'Bus'],
    4: ['ferry', 'Ferry'],
    5: ['tram', 'Cable tram'],
    6: ['lift', 'Aerial lift'],
    7: ['lift', 'Funicular'],
    11: ['trolleybus', 'Trolleybus'],
    12: ['metro', 'Monorail'],
  };
  const EXTENDED = {
    101: 'High-speed rail',
    102: 'Long-distance rail',
    103: 'Inter-regional rail',
    105: 'Sleeper rail',
    106: 'Regional rail',
    107: 'Tourist railway',
    108: 'Rail shuttle',
    109: 'Suburban railway',
    201: 'International coach',
    202: 'National coach',
    204: 'Regional coach',
    208: 'Commuter coach',
    401: 'Metro',
    402: 'Underground',
    403: 'Urban railway',
    405: 'Monorail',
    701: 'Regional bus',
    702: 'Express bus',
    704: 'Local bus',
    705: 'Night bus',
    710: 'Sightseeing bus',
    711: 'Shuttle bus',
    712: 'School bus',
    714: 'Rail replacement bus',
    715: 'Demand-responsive bus',
  };
  const GROUPS = [
    [100, 199, 'rail', 'Rail'],
    [200, 299, 'coach', 'Coach'],
    [300, 399, 'rail', 'Suburban railway'],
    [400, 499, 'metro', 'Urban rail'],
    [500, 699, 'metro', 'Metro'],
    [700, 799, 'bus', 'Bus'],
    [800, 899, 'trolleybus', 'Trolleybus'],
    [900, 999, 'tram', 'Tram'],
    [1000, 1099, 'ferry', 'Water transport'],
    [1100, 1199, 'air', 'Air'],
    [1200, 1299, 'ferry', 'Ferry'],
    [1300, 1399, 'lift', 'Aerial lift'],
    [1400, 1499, 'lift', 'Funicular'],
    [1500, 1599, 'taxi', 'Taxi'],
  ];

  // route_type -> {mode, label, known}
  GT.routeType = function (code) {
    const t = parseInt(code, 10);
    if (BASIC[t]) {
      return { mode: BASIC[t][0], label: BASIC[t][1], known: true };
    }
    for (const [from, to, mode, label] of GROUPS) {
      if (t >= from && t <= to) {
        return { mode, label: EXTENDED[t] || label, known: true };
      }
    }
    return { mode: 'other', label: code === '' ? 'Unknown' : 'Type ' + code, known: t >= 1700 && t < 1800 };
  };

  GT.LOCATION_TYPES = ['Stop', 'Station', 'Entrance', 'Node', 'Boarding area'];
  GT.PICKUP = ['', 'no boarding', 'phone to board', 'ask driver to board'];
  GT.DROPOFF = ['', 'no alighting', 'phone to alight', 'ask driver to alight'];
  GT.TRANSFER_TYPES = ['Recommended', 'Timed', 'Needs minimum time', 'Not possible', 'Stay on board', 'Board again'];
  GT.YESNO = ['unknown', 'yes', 'no'];

  GT.fieldDesc = function (file, field) {
    const f = GT.SCHEMA[file];
    return (f && f.fields[field]) || '';
  };
})(typeof window !== 'undefined' ? window : globalThis);
