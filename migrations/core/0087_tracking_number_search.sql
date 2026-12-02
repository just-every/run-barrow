-- RPT-006: exact, ASCII case-insensitive lookup of a recorded parcel number.
CREATE INDEX bw_tracking_code ON bw_tracking_packages(lower(json_extract(value_json,'$.code')));
