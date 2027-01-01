UPDATE shipments
SET origin_address = CASE
      WHEN origin_address = '' THEN 'Dr. Ambedkar Veedhi, Sampangi Ramnagar, Bengaluru, Karnataka 560001'
      ELSE origin_address
    END,
    destination_address = CASE
      WHEN destination_address <> '' THEN destination_address
      WHEN lower(destination) LIKE '%new delhi%' THEN 'Kartavya Path, India Gate, New Delhi, Delhi 110001'
      WHEN lower(destination) LIKE '%mumbai%' THEN 'Chhatrapati Shivaji Maharaj Terminus, Opp. BMC Building, Dr. Dadabhai Naoroji Road, Fort, Mumbai, Maharashtra 400001'
      WHEN lower(destination) LIKE '%hyderabad%' THEN 'Charminar Road, Char Kaman, Ghansi Bazaar, Hyderabad, Telangana 500002'
      WHEN lower(destination) LIKE '%pune%' THEN 'Aga Khan Palace, Nagar Road, Yerawada, Pune, Maharashtra 411006'
      WHEN lower(destination) LIKE '%chennai%' THEN 'Marina Beach, Kamarajar Salai, Chennai, Tamil Nadu 600005'
      WHEN lower(destination) LIKE '%jaipur%' THEN 'Hawa Mahal Road, Badi Choupad, Pink City, Jaipur, Rajasthan 302002'
      WHEN lower(destination) IN ('blr', 'bengaluru', 'bengaluru, karnataka') THEN 'Dr. Ambedkar Veedhi, Sampangi Ramnagar, Bengaluru, Karnataka 560001'
      ELSE concat(destination, ', ', destination_pincode)
    END,
    destination = CASE
      WHEN lower(destination) = 'blr' THEN 'Bengaluru, Karnataka'
      ELSE destination
    END,
    destination_pincode = CASE
      WHEN lower(destination) = 'blr' THEN '560001'
      WHEN destination_pincode = '' AND lower(destination) LIKE '%new delhi%' THEN '110001'
      WHEN destination_pincode = '' AND lower(destination) LIKE '%mumbai%' THEN '400001'
      WHEN destination_pincode = '' AND lower(destination) LIKE '%hyderabad%' THEN '500002'
      WHEN destination_pincode = '' AND lower(destination) LIKE '%pune%' THEN '411006'
      WHEN destination_pincode = '' AND lower(destination) LIKE '%chennai%' THEN '600005'
      WHEN destination_pincode = '' AND lower(destination) LIKE '%jaipur%' THEN '302002'
      ELSE destination_pincode
    END
WHERE origin_address = '' OR destination_address = '';
