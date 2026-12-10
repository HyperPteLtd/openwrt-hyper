// City names as the Hyper clients write them: country: { the service's spelling, folded (its
// usual one, another it may write, or the Chinese name): [Chinese name, English name] }. From
// hyper-desktop's translations/cities.json (the same file hyper-mobile ships); a city not here
// shows as the service writes it.
// i18n-ignore-start
export const cities = {
	AE: { "dubai": ["迪拜", "Dubai"], "迪拜": ["迪拜", "Dubai"] },
	AR: { "buenos aires": ["布宜诺斯艾利斯", "Buenos Aires"], "布宜诺斯艾利斯": ["布宜诺斯艾利斯", "Buenos Aires"] },
	AU: { "melbourne": ["墨尔本", "Melbourne"], "sydney": ["悉尼", "Sydney"], "墨尔本": ["墨尔本", "Melbourne"], "悉尼": ["悉尼", "Sydney"] },
	BR: { "sao paulo": ["圣保罗", "São Paulo"], "são paulo": ["圣保罗", "São Paulo"], "圣保罗": ["圣保罗", "São Paulo"] },
	CA: { "montreal": ["蒙特利尔", "Montreal"], "toronto": ["多伦多", "Toronto"], "vancouver": ["温哥华", "Vancouver"], "蒙特利尔": ["蒙特利尔", "Montreal"], "montréal": ["蒙特利尔", "Montreal"], "多伦多": ["多伦多", "Toronto"], "温哥华": ["温哥华", "Vancouver"] },
	CH: { "zurich": ["苏黎世", "Zurich"], "苏黎世": ["苏黎世", "Zurich"], "zürich": ["苏黎世", "Zurich"] },
	CN: { "beijing": ["北京", "Beijing"], "chengdu": ["成都", "Chengdu"], "guangzhou": ["广州", "Guangzhou"], "hangzhou": ["杭州", "Hangzhou"], "shanghai": ["上海", "Shanghai"], "shenzhen": ["深圳", "Shenzhen"], "北京": ["北京", "Beijing"], "成都": ["成都", "Chengdu"], "广州": ["广州", "Guangzhou"], "杭州": ["杭州", "Hangzhou"], "上海": ["上海", "Shanghai"], "深圳": ["深圳", "Shenzhen"] },
	DE: { "berlin": ["柏林", "Berlin"], "dusseldorf": ["杜塞尔多夫", "Düsseldorf"], "düsseldorf": ["杜塞尔多夫", "Düsseldorf"], "falkenstein": ["法尔肯施泰因", "Falkenstein"], "frankfurt": ["法兰克福", "Frankfurt"], "frankfurt am main": ["法兰克福", "Frankfurt"], "hamburg": ["汉堡", "Hamburg"], "munich": ["慕尼黑", "Munich"], "nuremberg": ["纽伦堡", "Nuremberg"], "柏林": ["柏林", "Berlin"], "杜塞尔多夫": ["杜塞尔多夫", "Düsseldorf"], "duesseldorf": ["杜塞尔多夫", "Düsseldorf"], "法尔肯施泰因": ["法尔肯施泰因", "Falkenstein"], "法兰克福": ["法兰克福", "Frankfurt"], "汉堡": ["汉堡", "Hamburg"], "慕尼黑": ["慕尼黑", "Munich"], "muenchen": ["慕尼黑", "Munich"], "münchen": ["慕尼黑", "Munich"], "纽伦堡": ["纽伦堡", "Nuremberg"], "nuernberg": ["纽伦堡", "Nuremberg"], "nürnberg": ["纽伦堡", "Nuremberg"] },
	ES: { "madrid": ["马德里", "Madrid"], "马德里": ["马德里", "Madrid"] },
	FI: { "helsinki": ["赫尔辛基", "Helsinki"], "赫尔辛基": ["赫尔辛基", "Helsinki"] },
	FR: { "marseille": ["马赛", "Marseille"], "paris": ["巴黎", "Paris"], "roubaix": ["鲁贝", "Roubaix"], "马赛": ["马赛", "Marseille"], "巴黎": ["巴黎", "Paris"], "鲁贝": ["鲁贝", "Roubaix"] },
	GB: { "birmingham": ["伯明翰", "Birmingham"], "coventry": ["考文垂", "Coventry"], "edinburgh": ["爱丁堡", "Edinburgh"], "london": ["伦敦", "London"], "manchester": ["曼彻斯特", "Manchester"], "伯明翰": ["伯明翰", "Birmingham"], "考文垂": ["考文垂", "Coventry"], "爱丁堡": ["爱丁堡", "Edinburgh"], "伦敦": ["伦敦", "London"], "曼彻斯特": ["曼彻斯特", "Manchester"] },
	HK: { "hong kong": ["香港", "Hong Kong"], "hongkong": ["香港", "Hong Kong"], "kowloon": ["九龙", "Kowloon"], "tsuen wan": ["荃湾", "Tsuen Wan"], "香港": ["香港", "Hong Kong"], "九龙": ["九龙", "Kowloon"], "荃湾": ["荃湾", "Tsuen Wan"] },
	ID: { "jakarta": ["雅加达", "Jakarta"], "雅加达": ["雅加达", "Jakarta"] },
	IE: { "dublin": ["都柏林", "Dublin"], "都柏林": ["都柏林", "Dublin"] },
	IN: { "bangalore": ["班加罗尔", "Bangalore"], "chennai": ["金奈", "Chennai"], "mumbai": ["孟买", "Mumbai"], "new delhi": ["新德里", "New Delhi"], "班加罗尔": ["班加罗尔", "Bangalore"], "金奈": ["金奈", "Chennai"], "孟买": ["孟买", "Mumbai"], "新德里": ["新德里", "New Delhi"] },
	IT: { "milan": ["米兰", "Milan"], "米兰": ["米兰", "Milan"], "milano": ["米兰", "Milan"] },
	JP: { "chiba": ["千叶", "Chiba"], "fukuoka": ["福冈", "Fukuoka"], "kyoto": ["京都", "Kyoto"], "nagoya": ["名古屋", "Nagoya"], "osaka": ["大阪", "Osaka"], "saitama": ["埼玉", "Saitama"], "sapporo": ["札幌", "Sapporo"], "tokyo": ["东京", "Tokyo"], "yokohama": ["横滨", "Yokohama"], "千叶": ["千叶", "Chiba"], "福冈": ["福冈", "Fukuoka"], "京都": ["京都", "Kyoto"], "名古屋": ["名古屋", "Nagoya"], "大阪": ["大阪", "Osaka"], "埼玉": ["埼玉", "Saitama"], "札幌": ["札幌", "Sapporo"], "东京": ["东京", "Tokyo"], "横滨": ["横滨", "Yokohama"] },
	KR: { "busan": ["釜山", "Busan"], "chuncheon": ["春川", "Chuncheon"], "daejeon": ["大田", "Daejeon"], "incheon": ["仁川", "Incheon"], "seoul": ["首尔", "Seoul"], "釜山": ["釜山", "Busan"], "春川": ["春川", "Chuncheon"], "大田": ["大田", "Daejeon"], "仁川": ["仁川", "Incheon"], "首尔": ["首尔", "Seoul"] },
	MO: { "macao": ["澳门", "Macau"], "macau": ["澳门", "Macau"], "澳门": ["澳门", "Macau"] },
	MX: { "mexico city": ["墨西哥城", "Mexico City"], "墨西哥城": ["墨西哥城", "Mexico City"] },
	MY: { "kuala lumpur": ["吉隆坡", "Kuala Lumpur"], "吉隆坡": ["吉隆坡", "Kuala Lumpur"] },
	NL: { "amsterdam": ["阿姆斯特丹", "Amsterdam"], "rotterdam": ["鹿特丹", "Rotterdam"], "阿姆斯特丹": ["阿姆斯特丹", "Amsterdam"], "鹿特丹": ["鹿特丹", "Rotterdam"] },
	NZ: { "auckland": ["奥克兰", "Auckland"], "奥克兰": ["奥克兰", "Auckland"] },
	PH: { "manila": ["马尼拉", "Manila"], "马尼拉": ["马尼拉", "Manila"] },
	PL: { "warsaw": ["华沙", "Warsaw"], "华沙": ["华沙", "Warsaw"] },
	RU: { "moscow": ["莫斯科", "Moscow"], "saint petersburg": ["圣彼得堡", "Saint Petersburg"], "莫斯科": ["莫斯科", "Moscow"], "圣彼得堡": ["圣彼得堡", "Saint Petersburg"] },
	SE: { "stockholm": ["斯德哥尔摩", "Stockholm"], "斯德哥尔摩": ["斯德哥尔摩", "Stockholm"] },
	SG: { "singapore": ["新加坡", "Singapore"], "新加坡": ["新加坡", "Singapore"] },
	TH: { "bangkok": ["曼谷", "Bangkok"], "曼谷": ["曼谷", "Bangkok"] },
	TR: { "istanbul": ["伊斯坦布尔", "Istanbul"], "伊斯坦布尔": ["伊斯坦布尔", "Istanbul"] },
	TW: { "changhua": ["彰化", "Changhua"], "hsinchu": ["新竹", "Hsinchu"], "kaohsiung": ["高雄", "Kaohsiung"], "new taipei": ["新北", "New Taipei"], "taichung": ["台中", "Taichung"], "taipei": ["台北", "Taipei"], "彰化": ["彰化", "Changhua"], "新竹": ["新竹", "Hsinchu"], "高雄": ["高雄", "Kaohsiung"], "新北": ["新北", "New Taipei"], "台中": ["台中", "Taichung"], "台北": ["台北", "Taipei"] },
	US: { "ashburn": ["阿什本", "Ashburn"], "atlanta": ["亚特兰大", "Atlanta"], "boston": ["波士顿", "Boston"], "chicago": ["芝加哥", "Chicago"], "dallas": ["达拉斯", "Dallas"], "denver": ["丹佛", "Denver"], "fremont": ["弗里蒙特", "Fremont"], "honolulu": ["檀香山", "Honolulu"], "houston": ["休斯敦", "Houston"], "kansas city": ["堪萨斯城", "Kansas City"], "las vegas": ["拉斯维加斯", "Las Vegas"], "los angeles": ["洛杉矶", "Los Angeles"], "miami": ["迈阿密", "Miami"], "new jersey": ["新泽西", "New Jersey"], "new york": ["纽约", "New York"], "new york city": ["纽约", "New York"], "newark": ["纽瓦克", "Newark"], "phoenix": ["凤凰城", "Phoenix"], "piscataway": ["皮斯卡塔韦", "Piscataway"], "portland": ["波特兰", "Portland"], "salt lake city": ["盐湖城", "Salt Lake City"], "san francisco": ["旧金山", "San Francisco"], "san jose": ["圣何塞", "San Jose"], "santa clara": ["圣克拉拉", "Santa Clara"], "seattle": ["西雅图", "Seattle"], "silicon valley": ["硅谷", "Silicon Valley"], "virginia": ["弗吉尼亚", "Virginia"], "washington": ["华盛顿", "Washington"], "阿什本": ["阿什本", "Ashburn"], "亚特兰大": ["亚特兰大", "Atlanta"], "波士顿": ["波士顿", "Boston"], "芝加哥": ["芝加哥", "Chicago"], "达拉斯": ["达拉斯", "Dallas"], "丹佛": ["丹佛", "Denver"], "弗里蒙特": ["弗里蒙特", "Fremont"], "檀香山": ["檀香山", "Honolulu"], "休斯敦": ["休斯敦", "Houston"], "堪萨斯城": ["堪萨斯城", "Kansas City"], "拉斯维加斯": ["拉斯维加斯", "Las Vegas"], "洛杉矶": ["洛杉矶", "Los Angeles"], "la": ["洛杉矶", "Los Angeles"], "迈阿密": ["迈阿密", "Miami"], "新泽西": ["新泽西", "New Jersey"], "纽约": ["纽约", "New York"], "nyc": ["纽约", "New York"], "纽瓦克": ["纽瓦克", "Newark"], "凤凰城": ["凤凰城", "Phoenix"], "皮斯卡塔韦": ["皮斯卡塔韦", "Piscataway"], "波特兰": ["波特兰", "Portland"], "盐湖城": ["盐湖城", "Salt Lake City"], "旧金山": ["旧金山", "San Francisco"], "圣何塞": ["圣何塞", "San Jose"], "圣克拉拉": ["圣克拉拉", "Santa Clara"], "西雅图": ["西雅图", "Seattle"], "硅谷": ["硅谷", "Silicon Valley"], "弗吉尼亚": ["弗吉尼亚", "Virginia"], "华盛顿": ["华盛顿", "Washington"], "washington d.c.": ["华盛顿", "Washington"], "washington dc": ["华盛顿", "Washington"] },
	VN: { "hanoi": ["河内", "Hanoi"], "ho chi minh": ["胡志明市", "Ho Chi Minh City"], "ho chi minh city": ["胡志明市", "Ho Chi Minh City"], "河内": ["河内", "Hanoi"], "胡志明市": ["胡志明市", "Ho Chi Minh City"], "saigon": ["胡志明市", "Ho Chi Minh City"] },
	ZA: { "johannesburg": ["约翰内斯堡", "Johannesburg"], "约翰内斯堡": ["约翰内斯堡", "Johannesburg"] },
};
// i18n-ignore-end
