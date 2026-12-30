/**
 * Compact offline world gazetteer and simplified landmass outlines for
 * multi-city / multi-country Recap Poster Studio v2 maps.
 * Zero network calls, zero external dependencies.
 */

export interface WorldCityEntry {
  lat: number;
  lon: number;
  cityZh: string;
  cityEn: string;
  countryZh: string;
  countryEn: string;
  countryCode: string;
}

export interface CountryBboxEntry {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  countryZh: string;
  countryEn: string;
  countryCode: string;
}

export interface ResolvedGeoLocation {
  cityZh: string;
  cityEn: string;
  countryZh: string;
  countryEn: string;
  countryCode: string;
  matchedCity: boolean;
}

/**
 * Curated list of ~135 major global & running/marathon cities.
 */
export const WORLD_CITIES: ReadonlyArray<WorldCityEntry> = [
  // China (Mainland + HK/MO/TW)
  { lat: 31.2304, lon: 121.4737, cityZh: '上海', cityEn: 'Shanghai', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 39.9042, lon: 116.4074, cityZh: '北京', cityEn: 'Beijing', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 22.5431, lon: 114.0579, cityZh: '深圳', cityEn: 'Shenzhen', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 23.1291, lon: 113.2644, cityZh: '广州', cityEn: 'Guangzhou', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 30.2741, lon: 120.1551, cityZh: '杭州', cityEn: 'Hangzhou', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 32.0603, lon: 118.7969, cityZh: '南京', cityEn: 'Nanjing', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 31.2989, lon: 120.5853, cityZh: '苏州', cityEn: 'Suzhou', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 31.4912, lon: 120.3119, cityZh: '无锡', cityEn: 'Wuxi', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 29.8683, lon: 121.544, cityZh: '宁波', cityEn: 'Ningbo', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 30.5728, lon: 104.0668, cityZh: '成都', cityEn: 'Chengdu', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 29.563, lon: 106.5516, cityZh: '重庆', cityEn: 'Chongqing', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 30.5928, lon: 114.3055, cityZh: '武汉', cityEn: 'Wuhan', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 34.3416, lon: 108.9398, cityZh: '西安', cityEn: "Xi'an", countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 24.4798, lon: 118.0894, cityZh: '厦门', cityEn: 'Xiamen', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 26.0745, lon: 119.2965, cityZh: '福州', cityEn: 'Fuzhou', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 36.0671, lon: 120.3826, cityZh: '青岛', cityEn: 'Qingdao', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 38.914, lon: 121.6147, cityZh: '大连', cityEn: 'Dalian', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 39.3434, lon: 117.3616, cityZh: '天津', cityEn: 'Tianjin', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 41.8057, lon: 123.4315, cityZh: '沈阳', cityEn: 'Shenyang', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 45.8038, lon: 126.5349, cityZh: '哈尔滨', cityEn: 'Harbin', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 28.2282, lon: 112.9388, cityZh: '长沙', cityEn: 'Changsha', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 34.7466, lon: 113.6253, cityZh: '郑州', cityEn: 'Zhengzhou', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 31.8206, lon: 117.2272, cityZh: '合肥', cityEn: 'Hefei', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 25.0389, lon: 102.7183, cityZh: '昆明', cityEn: 'Kunming', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 36.0611, lon: 103.8343, cityZh: '兰州', cityEn: 'Lanzhou', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 18.2528, lon: 109.512, cityZh: '三亚', cityEn: 'Sanya', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 20.044, lon: 110.1999, cityZh: '海口', cityEn: 'Haikou', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { lat: 22.3193, lon: 114.1694, cityZh: '香港', cityEn: 'Hong Kong', countryZh: '中国香港', countryEn: 'Hong Kong', countryCode: 'HK' },
  { lat: 22.1987, lon: 113.5439, cityZh: '澳门', cityEn: 'Macao', countryZh: '中国澳门', countryEn: 'Macao', countryCode: 'MO' },
  { lat: 25.033, lon: 121.5654, cityZh: '台北', cityEn: 'Taipei', countryZh: '中国台湾', countryEn: 'Taiwan', countryCode: 'TW' },
  { lat: 22.6273, lon: 120.3014, cityZh: '高雄', cityEn: 'Kaohsiung', countryZh: '中国台湾', countryEn: 'Taiwan', countryCode: 'TW' },
  { lat: 24.1477, lon: 120.6736, cityZh: '台中', cityEn: 'Taichung', countryZh: '中国台湾', countryEn: 'Taiwan', countryCode: 'TW' },
  { lat: 29.65, lon: 91.1, cityZh: '拉萨', cityEn: 'Lhasa', countryZh: '中国', countryEn: 'China', countryCode: 'CN' },

  // Malaysia, Singapore & Southeast Asia
  { lat: 3.139, lon: 101.6869, cityZh: '吉隆坡', cityEn: 'Kuala Lumpur', countryZh: '马来西亚', countryEn: 'Malaysia', countryCode: 'MY' },
  { lat: 5.4141, lon: 100.3288, cityZh: '槟城', cityEn: 'Penang', countryZh: '马来西亚', countryEn: 'Malaysia', countryCode: 'MY' },
  { lat: 1.4927, lon: 103.7414, cityZh: '新山', cityEn: 'Johor Bahru', countryZh: '马来西亚', countryEn: 'Malaysia', countryCode: 'MY' },
  { lat: 5.9804, lon: 116.0735, cityZh: '亚庇', cityEn: 'Kota Kinabalu', countryZh: '马来西亚', countryEn: 'Malaysia', countryCode: 'MY' },
  { lat: 1.5533, lon: 110.3592, cityZh: '古晋', cityEn: 'Kuching', countryZh: '马来西亚', countryEn: 'Malaysia', countryCode: 'MY' },
  { lat: 2.1896, lon: 102.2501, cityZh: '马六甲', cityEn: 'Malacca', countryZh: '马来西亚', countryEn: 'Malaysia', countryCode: 'MY' },
  { lat: 4.5975, lon: 101.0901, cityZh: '怡保', cityEn: 'Ipoh', countryZh: '马来西亚', countryEn: 'Malaysia', countryCode: 'MY' },
  { lat: 1.3521, lon: 103.8198, cityZh: '新加坡', cityEn: 'Singapore', countryZh: '新加坡', countryEn: 'Singapore', countryCode: 'SG' },
  { lat: 13.7563, lon: 100.5018, cityZh: '曼谷', cityEn: 'Bangkok', countryZh: '泰国', countryEn: 'Thailand', countryCode: 'TH' },
  { lat: 18.7883, lon: 98.9853, cityZh: '清迈', cityEn: 'Chiang Mai', countryZh: '泰国', countryEn: 'Thailand', countryCode: 'TH' },
  { lat: 7.8804, lon: 98.3923, cityZh: '普吉', cityEn: 'Phuket', countryZh: '泰国', countryEn: 'Thailand', countryCode: 'TH' },
  { lat: 10.8231, lon: 106.6297, cityZh: '胡志明市', cityEn: 'Ho Chi Minh City', countryZh: '越南', countryEn: 'Vietnam', countryCode: 'VN' },
  { lat: 21.0278, lon: 105.8342, cityZh: '河内', cityEn: 'Hanoi', countryZh: '越南', countryEn: 'Vietnam', countryCode: 'VN' },
  { lat: 16.0544, lon: 108.2022, cityZh: '岘港', cityEn: 'Da Nang', countryZh: '越南', countryEn: 'Vietnam', countryCode: 'VN' },
  { lat: -6.2088, lon: 106.8456, cityZh: '雅加达', cityEn: 'Jakarta', countryZh: '印度尼西亚', countryEn: 'Indonesia', countryCode: 'ID' },
  { lat: -8.65, lon: 115.2167, cityZh: '巴厘岛', cityEn: 'Bali', countryZh: '印度尼西亚', countryEn: 'Indonesia', countryCode: 'ID' },
  { lat: -7.7956, lon: 110.3695, cityZh: '日惹', cityEn: 'Yogyakarta', countryZh: '印度尼西亚', countryEn: 'Indonesia', countryCode: 'ID' },
  { lat: 14.5995, lon: 120.9842, cityZh: '马尼拉', cityEn: 'Manila', countryZh: '菲律宾', countryEn: 'Philippines', countryCode: 'PH' },
  { lat: 10.3157, lon: 123.8854, cityZh: '宿务', cityEn: 'Cebu', countryZh: '菲律宾', countryEn: 'Philippines', countryCode: 'PH' },
  { lat: 11.5564, lon: 104.9282, cityZh: '金边', cityEn: 'Phnom Penh', countryZh: '柬埔寨', countryEn: 'Cambodia', countryCode: 'KH' },

  // Japan & Korea
  { lat: 35.6762, lon: 139.6503, cityZh: '东京', cityEn: 'Tokyo', countryZh: '日本', countryEn: 'Japan', countryCode: 'JP' },
  { lat: 35.4437, lon: 139.638, cityZh: '横滨', cityEn: 'Yokohama', countryZh: '日本', countryEn: 'Japan', countryCode: 'JP' },
  { lat: 34.6937, lon: 135.5023, cityZh: '大阪', cityEn: 'Osaka', countryZh: '日本', countryEn: 'Japan', countryCode: 'JP' },
  { lat: 35.0116, lon: 135.7681, cityZh: '京都', cityEn: 'Kyoto', countryZh: '日本', countryEn: 'Japan', countryCode: 'JP' },
  { lat: 34.6901, lon: 135.1955, cityZh: '神户', cityEn: 'Kobe', countryZh: '日本', countryEn: 'Japan', countryCode: 'JP' },
  { lat: 35.1815, lon: 136.9066, cityZh: '名古屋', cityEn: 'Nagoya', countryZh: '日本', countryEn: 'Japan', countryCode: 'JP' },
  { lat: 43.0618, lon: 141.3545, cityZh: '札幌', cityEn: 'Sapporo', countryZh: '日本', countryEn: 'Japan', countryCode: 'JP' },
  { lat: 33.5902, lon: 130.4017, cityZh: '福冈', cityEn: 'Fukuoka', countryZh: '日本', countryEn: 'Japan', countryCode: 'JP' },
  { lat: 38.2682, lon: 140.8694, cityZh: '仙台', cityEn: 'Sendai', countryZh: '日本', countryEn: 'Japan', countryCode: 'JP' },
  { lat: 34.3853, lon: 132.4553, cityZh: '广岛', cityEn: 'Hiroshima', countryZh: '日本', countryEn: 'Japan', countryCode: 'JP' },
  { lat: 26.2124, lon: 127.6809, cityZh: '那霸', cityEn: 'Naha', countryZh: '日本', countryEn: 'Japan', countryCode: 'JP' },
  { lat: 37.5665, lon: 126.978, cityZh: '首尔', cityEn: 'Seoul', countryZh: '韩国', countryEn: 'South Korea', countryCode: 'KR' },
  { lat: 35.1796, lon: 129.0756, cityZh: '釜山', cityEn: 'Busan', countryZh: '韩国', countryEn: 'South Korea', countryCode: 'KR' },
  { lat: 33.4996, lon: 126.5312, cityZh: '济州', cityEn: 'Jeju', countryZh: '韩国', countryEn: 'South Korea', countryCode: 'KR' },
  { lat: 35.8714, lon: 128.6014, cityZh: '大邱', cityEn: 'Daegu', countryZh: '韩国', countryEn: 'South Korea', countryCode: 'KR' },
  { lat: 37.4563, lon: 126.7052, cityZh: '仁川', cityEn: 'Incheon', countryZh: '韩国', countryEn: 'South Korea', countryCode: 'KR' },

  // South Asia & Middle East
  { lat: 28.6139, lon: 77.209, cityZh: '新德里', cityEn: 'New Delhi', countryZh: '印度', countryEn: 'India', countryCode: 'IN' },
  { lat: 19.076, lon: 72.8777, cityZh: '孟买', cityEn: 'Mumbai', countryZh: '印度', countryEn: 'India', countryCode: 'IN' },
  { lat: 12.9716, lon: 77.5946, cityZh: '班加罗尔', cityEn: 'Bengaluru', countryZh: '印度', countryEn: 'India', countryCode: 'IN' },
  { lat: 25.2048, lon: 55.2708, cityZh: '迪拜', cityEn: 'Dubai', countryZh: '阿联酋', countryEn: 'UAE', countryCode: 'AE' },
  { lat: 24.4539, lon: 54.3773, cityZh: '阿布扎比', cityEn: 'Abu Dhabi', countryZh: '阿联酋', countryEn: 'UAE', countryCode: 'AE' },
  { lat: 25.2854, lon: 51.531, cityZh: '多哈', cityEn: 'Doha', countryZh: '卡塔尔', countryEn: 'Qatar', countryCode: 'QA' },
  { lat: 41.0082, lon: 28.9784, cityZh: '伊斯坦布尔', cityEn: 'Istanbul', countryZh: '土耳其', countryEn: 'Turkey', countryCode: 'TR' },

  // Europe
  { lat: 51.5072, lon: -0.1276, cityZh: '伦敦', cityEn: 'London', countryZh: '英国', countryEn: 'United Kingdom', countryCode: 'GB' },
  { lat: 53.4808, lon: -2.2426, cityZh: '曼彻斯特', cityEn: 'Manchester', countryZh: '英国', countryEn: 'United Kingdom', countryCode: 'GB' },
  { lat: 55.9533, lon: -3.1883, cityZh: '爱丁堡', cityEn: 'Edinburgh', countryZh: '英国', countryEn: 'United Kingdom', countryCode: 'GB' },
  { lat: 53.3498, lon: -6.2603, cityZh: '都柏林', cityEn: 'Dublin', countryZh: '爱尔兰', countryEn: 'Ireland', countryCode: 'IE' },
  { lat: 48.8566, lon: 2.3522, cityZh: '巴黎', cityEn: 'Paris', countryZh: '法国', countryEn: 'France', countryCode: 'FR' },
  { lat: 45.764, lon: 4.8357, cityZh: '里昂', cityEn: 'Lyon', countryZh: '法国', countryEn: 'France', countryCode: 'FR' },
  { lat: 43.7102, lon: 7.262, cityZh: '尼斯', cityEn: 'Nice', countryZh: '法国', countryEn: 'France', countryCode: 'FR' },
  { lat: 52.52, lon: 13.405, cityZh: '柏林', cityEn: 'Berlin', countryZh: '德国', countryEn: 'Germany', countryCode: 'DE' },
  { lat: 48.1351, lon: 11.582, cityZh: '慕尼黑', cityEn: 'Munich', countryZh: '德国', countryEn: 'Germany', countryCode: 'DE' },
  { lat: 50.1109, lon: 8.6821, cityZh: '法兰克福', cityEn: 'Frankfurt', countryZh: '德国', countryEn: 'Germany', countryCode: 'DE' },
  { lat: 53.5511, lon: 9.9937, cityZh: '汉堡', cityEn: 'Hamburg', countryZh: '德国', countryEn: 'Germany', countryCode: 'DE' },
  { lat: 52.3676, lon: 4.9041, cityZh: '阿姆斯特丹', cityEn: 'Amsterdam', countryZh: '荷兰', countryEn: 'Netherlands', countryCode: 'NL' },
  { lat: 51.9244, lon: 4.4777, cityZh: '鹿特丹', cityEn: 'Rotterdam', countryZh: '荷兰', countryEn: 'Netherlands', countryCode: 'NL' },
  { lat: 50.8503, lon: 4.3517, cityZh: '布鲁塞尔', cityEn: 'Brussels', countryZh: '比利时', countryEn: 'Belgium', countryCode: 'BE' },
  { lat: 47.3769, lon: 8.5417, cityZh: '苏黎世', cityEn: 'Zurich', countryZh: '瑞士', countryEn: 'Switzerland', countryCode: 'CH' },
  { lat: 46.2044, lon: 6.1432, cityZh: '日内瓦', cityEn: 'Geneva', countryZh: '瑞士', countryEn: 'Switzerland', countryCode: 'CH' },
  { lat: 45.9237, lon: 6.8694, cityZh: '霞慕尼', cityEn: 'Chamonix', countryZh: '法国', countryEn: 'France', countryCode: 'FR' },
  { lat: 41.9028, lon: 12.4964, cityZh: '罗马', cityEn: 'Rome', countryZh: '意大利', countryEn: 'Italy', countryCode: 'IT' },
  { lat: 45.4642, lon: 9.19, cityZh: '米兰', cityEn: 'Milan', countryZh: '意大利', countryEn: 'Italy', countryCode: 'IT' },
  { lat: 43.7696, lon: 11.2558, cityZh: '佛罗伦萨', cityEn: 'Florence', countryZh: '意大利', countryEn: 'Italy', countryCode: 'IT' },
  { lat: 40.4168, lon: -3.7038, cityZh: '马德里', cityEn: 'Madrid', countryZh: '西班牙', countryEn: 'Spain', countryCode: 'ES' },
  { lat: 41.3874, lon: 2.1686, cityZh: '巴塞罗那', cityEn: 'Barcelona', countryZh: '西班牙', countryEn: 'Spain', countryCode: 'ES' },
  { lat: 39.4699, lon: -0.3763, cityZh: '瓦伦西亚', cityEn: 'Valencia', countryZh: '西班牙', countryEn: 'Spain', countryCode: 'ES' },
  { lat: 38.7223, lon: -9.1393, cityZh: '里斯本', cityEn: 'Lisbon', countryZh: '葡萄牙', countryEn: 'Portugal', countryCode: 'PT' },
  { lat: 48.2082, lon: 16.3738, cityZh: '维也纳', cityEn: 'Vienna', countryZh: '奥地利', countryEn: 'Austria', countryCode: 'AT' },
  { lat: 50.0755, lon: 14.4378, cityZh: '布拉格', cityEn: 'Prague', countryZh: '捷克', countryEn: 'Czechia', countryCode: 'CZ' },
  { lat: 47.4979, lon: 19.0402, cityZh: '布达佩斯', cityEn: 'Budapest', countryZh: '匈牙利', countryEn: 'Hungary', countryCode: 'HU' },
  { lat: 55.6761, lon: 12.5683, cityZh: '哥本哈根', cityEn: 'Copenhagen', countryZh: '丹麦', countryEn: 'Denmark', countryCode: 'DK' },
  { lat: 59.3293, lon: 18.0686, cityZh: '斯德哥尔摩', cityEn: 'Stockholm', countryZh: '瑞典', countryEn: 'Sweden', countryCode: 'SE' },
  { lat: 59.9139, lon: 10.7522, cityZh: '奥斯陆', cityEn: 'Oslo', countryZh: '挪威', countryEn: 'Norway', countryCode: 'NO' },
  { lat: 60.1699, lon: 24.9384, cityZh: '赫尔辛基', cityEn: 'Helsinki', countryZh: '芬兰', countryEn: 'Finland', countryCode: 'FI' },
  { lat: 64.1466, lon: -21.9426, cityZh: '雷克雅未克', cityEn: 'Reykjavik', countryZh: '冰岛', countryEn: 'Iceland', countryCode: 'IS' },
  { lat: 37.9838, lon: 23.7275, cityZh: '雅典', cityEn: 'Athens', countryZh: '希腊', countryEn: 'Greece', countryCode: 'GR' },
  { lat: 55.7558, lon: 37.6173, cityZh: '莫斯科', cityEn: 'Moscow', countryZh: '俄罗斯', countryEn: 'Russia', countryCode: 'RU' },

  // North America
  { lat: 40.7128, lon: -74.006, cityZh: '纽约', cityEn: 'New York', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 42.3601, lon: -71.0589, cityZh: '波士顿', cityEn: 'Boston', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 41.8781, lon: -87.6298, cityZh: '芝加哥', cityEn: 'Chicago', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 34.0522, lon: -118.2437, cityZh: '洛杉矶', cityEn: 'Los Angeles', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 37.7749, lon: -122.4194, cityZh: '旧金山', cityEn: 'San Francisco', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 47.6062, lon: -122.3321, cityZh: '西雅图', cityEn: 'Seattle', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 45.5152, lon: -122.6784, cityZh: '波特兰', cityEn: 'Portland', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 38.9072, lon: -77.0369, cityZh: '华盛顿', cityEn: 'Washington', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 25.7617, lon: -80.1918, cityZh: '迈阿密', cityEn: 'Miami', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 30.2672, lon: -97.7431, cityZh: '奥斯汀', cityEn: 'Austin', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 39.7392, lon: -104.9903, cityZh: '丹佛', cityEn: 'Denver', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 40.015, lon: -105.2705, cityZh: '博尔德', cityEn: 'Boulder', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 32.7157, lon: -117.1611, cityZh: '圣地亚哥', cityEn: 'San Diego', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 21.3069, lon: -157.8583, cityZh: '檀香山', cityEn: 'Honolulu', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 29.7604, lon: -95.3698, cityZh: '休斯顿', cityEn: 'Houston', countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { lat: 49.2827, lon: -123.1207, cityZh: '温哥华', cityEn: 'Vancouver', countryZh: '加拿大', countryEn: 'Canada', countryCode: 'CA' },
  { lat: 43.6532, lon: -79.3832, cityZh: '多伦多', cityEn: 'Toronto', countryZh: '加拿大', countryEn: 'Canada', countryCode: 'CA' },
  { lat: 45.5017, lon: -73.5673, cityZh: '蒙特利尔', cityEn: 'Montreal', countryZh: '加拿大', countryEn: 'Canada', countryCode: 'CA' },
  { lat: 51.0447, lon: -114.0719, cityZh: '卡尔加里', cityEn: 'Calgary', countryZh: '加拿大', countryEn: 'Canada', countryCode: 'CA' },
  { lat: 19.4326, lon: -99.1332, cityZh: '墨西哥城', cityEn: 'Mexico City', countryZh: '墨西哥', countryEn: 'Mexico', countryCode: 'MX' },

  // Oceania
  { lat: -33.8688, lon: 151.2093, cityZh: '悉尼', cityEn: 'Sydney', countryZh: '澳大利亚', countryEn: 'Australia', countryCode: 'AU' },
  { lat: -37.8136, lon: 144.9631, cityZh: '墨尔本', cityEn: 'Melbourne', countryZh: '澳大利亚', countryEn: 'Australia', countryCode: 'AU' },
  { lat: -27.4698, lon: 153.0251, cityZh: '布里斯班', cityEn: 'Brisbane', countryZh: '澳大利亚', countryEn: 'Australia', countryCode: 'AU' },
  { lat: -28.0167, lon: 153.4, cityZh: '黄金海岸', cityEn: 'Gold Coast', countryZh: '澳大利亚', countryEn: 'Australia', countryCode: 'AU' },
  { lat: -31.9505, lon: 115.8605, cityZh: '珀斯', cityEn: 'Perth', countryZh: '澳大利亚', countryEn: 'Australia', countryCode: 'AU' },
  { lat: -36.8485, lon: 174.7633, cityZh: '奥克兰', cityEn: 'Auckland', countryZh: '新西兰', countryEn: 'New Zealand', countryCode: 'NZ' },
  { lat: -45.0312, lon: 168.6626, cityZh: '皇后镇', cityEn: 'Queenstown', countryZh: '新西兰', countryEn: 'New Zealand', countryCode: 'NZ' },

  // South America & Africa
  { lat: -23.5505, lon: -46.6333, cityZh: '圣保罗', cityEn: 'São Paulo', countryZh: '巴西', countryEn: 'Brazil', countryCode: 'BR' },
  { lat: -22.9068, lon: -43.1729, cityZh: '里约热内卢', cityEn: 'Rio de Janeiro', countryZh: '巴西', countryEn: 'Brazil', countryCode: 'BR' },
  { lat: -34.6037, lon: -58.3816, cityZh: '布宜诺斯艾利斯', cityEn: 'Buenos Aires', countryZh: '阿根廷', countryEn: 'Argentina', countryCode: 'AR' },
  { lat: -33.4489, lon: -70.6693, cityZh: '圣地亚哥', cityEn: 'Santiago', countryZh: '智利', countryEn: 'Chile', countryCode: 'CL' },
  { lat: -33.9249, lon: 18.4241, cityZh: '开普敦', cityEn: 'Cape Town', countryZh: '南非', countryEn: 'South Africa', countryCode: 'ZA' },
  { lat: -1.2921, lon: 36.8219, cityZh: '内罗毕', cityEn: 'Nairobi', countryZh: '肯尼亚', countryEn: 'Kenya', countryCode: 'KE' },
  { lat: 30.0444, lon: 31.2357, cityZh: '开罗', cityEn: 'Cairo', countryZh: '埃及', countryEn: 'Egypt', countryCode: 'EG' },
  { lat: 31.6295, lon: -7.9811, cityZh: '马拉喀什', cityEn: 'Marrakesh', countryZh: '摩洛哥', countryEn: 'Morocco', countryCode: 'MA' },
];

/**
 * Coarse country bounding-box fallback (checked in ascending area order so small
 * nations like Singapore, Taiwan, Japan, UK match before larger neighbors).
 */
export const WORLD_COUNTRY_BBOXES: ReadonlyArray<CountryBboxEntry> = [
  { minLat: 1.15, maxLat: 1.48, minLon: 103.6, maxLon: 104.05, countryZh: '新加坡', countryEn: 'Singapore', countryCode: 'SG' },
  { minLat: 22.15, maxLat: 22.56, minLon: 113.83, maxLon: 114.44, countryZh: '中国香港', countryEn: 'Hong Kong', countryCode: 'HK' },
  { minLat: 21.88, maxLat: 25.35, minLon: 120.0, maxLon: 122.05, countryZh: '中国台湾', countryEn: 'Taiwan', countryCode: 'TW' },
  { minLat: 0.85, maxLat: 7.4, minLon: 99.6, maxLon: 119.3, countryZh: '马来西亚', countryEn: 'Malaysia', countryCode: 'MY' },
  { minLat: 33.1, maxLat: 38.65, minLon: 125.0, maxLon: 129.6, countryZh: '韩国', countryEn: 'South Korea', countryCode: 'KR' },
  { minLat: 24.0, maxLat: 45.6, minLon: 122.9, maxLon: 146.0, countryZh: '日本', countryEn: 'Japan', countryCode: 'JP' },
  { minLat: 5.6, maxLat: 20.5, minLon: 97.3, maxLon: 105.7, countryZh: '泰国', countryEn: 'Thailand', countryCode: 'TH' },
  { minLat: 8.5, maxLat: 23.4, minLon: 102.1, maxLon: 109.5, countryZh: '越南', countryEn: 'Vietnam', countryCode: 'VN' },
  { minLat: -11.0, maxLat: 6.1, minLon: 95.0, maxLon: 141.0, countryZh: '印度尼西亚', countryEn: 'Indonesia', countryCode: 'ID' },
  { minLat: 4.6, maxLat: 21.1, minLon: 116.9, maxLon: 126.6, countryZh: '菲律宾', countryEn: 'Philippines', countryCode: 'PH' },
  { minLat: 45.8, maxLat: 47.8, minLon: 5.9, maxLon: 10.5, countryZh: '瑞士', countryEn: 'Switzerland', countryCode: 'CH' },
  { minLat: 50.7, maxLat: 53.6, minLon: 3.3, maxLon: 7.2, countryZh: '荷兰', countryEn: 'Netherlands', countryCode: 'NL' },
  { minLat: 49.5, maxLat: 51.5, minLon: 2.5, maxLon: 6.4, countryZh: '比利时', countryEn: 'Belgium', countryCode: 'BE' },
  { minLat: 46.3, maxLat: 49.0, minLon: 9.5, maxLon: 17.2, countryZh: '奥地利', countryEn: 'Austria', countryCode: 'AT' },
  { minLat: 49.9, maxLat: 59.4, minLon: -8.2, maxLon: 1.8, countryZh: '英国', countryEn: 'United Kingdom', countryCode: 'GB' },
  { minLat: 41.3, maxLat: 51.1, minLon: -5.2, maxLon: 9.6, countryZh: '法国', countryEn: 'France', countryCode: 'FR' },
  { minLat: 47.2, maxLat: 55.1, minLon: 5.8, maxLon: 15.1, countryZh: '德国', countryEn: 'Germany', countryCode: 'DE' },
  { minLat: 36.6, maxLat: 47.1, minLon: 6.6, maxLon: 18.6, countryZh: '意大利', countryEn: 'Italy', countryCode: 'IT' },
  { minLat: 36.0, maxLat: 43.8, minLon: -9.3, maxLon: 4.3, countryZh: '西班牙', countryEn: 'Spain', countryCode: 'ES' },
  { minLat: 36.9, maxLat: 42.2, minLon: -9.5, maxLon: -6.2, countryZh: '葡萄牙', countryEn: 'Portugal', countryCode: 'PT' },
  { minLat: 55.3, maxLat: 69.1, minLon: 11.0, maxLon: 24.2, countryZh: '瑞典', countryEn: 'Sweden', countryCode: 'SE' },
  { minLat: 57.9, maxLat: 71.2, minLon: 4.5, maxLon: 31.1, countryZh: '挪威', countryEn: 'Norway', countryCode: 'NO' },
  { minLat: 18.0, maxLat: 53.6, minLon: 73.5, maxLon: 135.1, countryZh: '中国', countryEn: 'China', countryCode: 'CN' },
  { minLat: 8.0, maxLat: 35.5, minLon: 68.1, maxLon: 97.4, countryZh: '印度', countryEn: 'India', countryCode: 'IN' },
  { minLat: -47.3, maxLat: -34.4, minLon: 166.4, maxLon: 178.6, countryZh: '新西兰', countryEn: 'New Zealand', countryCode: 'NZ' },
  { minLat: -43.7, maxLat: -10.5, minLon: 112.9, maxLon: 154.0, countryZh: '澳大利亚', countryEn: 'Australia', countryCode: 'AU' },
  { minLat: 24.5, maxLat: 49.4, minLon: -125.0, maxLon: -66.9, countryZh: '美国', countryEn: 'United States', countryCode: 'US' },
  { minLat: 41.7, maxLat: 83.1, minLon: -141.0, maxLon: -52.6, countryZh: '加拿大', countryEn: 'Canada', countryCode: 'CA' },
  { minLat: 14.5, maxLat: 32.7, minLon: -118.4, maxLon: -86.7, countryZh: '墨西哥', countryEn: 'Mexico', countryCode: 'MX' },
  { minLat: -33.7, maxLat: 5.3, minLon: -74.0, maxLon: -34.7, countryZh: '巴西', countryEn: 'Brazil', countryCode: 'BR' },
  { minLat: -55.1, maxLat: -21.8, minLon: -73.6, maxLon: -53.6, countryZh: '阿根廷', countryEn: 'Argentina', countryCode: 'AR' },
  { minLat: -34.9, maxLat: -22.1, minLon: 16.4, maxLon: 32.9, countryZh: '南非', countryEn: 'South Africa', countryCode: 'ZA' },
  { minLat: -4.7, maxLat: 5.0, minLon: 33.9, maxLon: 41.9, countryZh: '肯尼亚', countryEn: 'Kenya', countryCode: 'KE' },
  { minLat: 41.2, maxLat: 81.9, minLon: 27.0, maxLon: 180.0, countryZh: '俄罗斯', countryEn: 'Russia', countryCode: 'RU' },
];

const SORTED_COUNTRY_BBOXES = WORLD_COUNTRY_BBOXES.slice().sort((a, b) => {
  const areaA = (a.maxLat - a.minLat) * (a.maxLon - a.minLon);
  const areaB = (b.maxLat - b.minLat) * (b.maxLon - b.minLon);
  return areaA - areaB;
});

/**
 * Lightweight simplified world landmass polygons as `[lon, lat]` closed loops (~200 vertices total).
 */
export const WORLD_LANDMASS_OUTLINES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  // Eurasia
  [
    [-9, 37], [-9, 43], [-2, 43], [-4, 48], [2, 51], [8, 54], [10, 57], [5, 61],
    [12, 66], [24, 70], [32, 69], [42, 67], [58, 70], [72, 73], [104, 76], [130, 73],
    [160, 70], [176, 66], [162, 59], [157, 51], [142, 54], [138, 45], [130, 42], [129, 35],
    [126, 37], [124, 40], [118, 39], [122, 37], [120, 34], [122, 31], [120, 26], [117, 23],
    [110, 20], [108, 21], [109, 12], [105, 9], [101, 13], [103, 2], [100, 3], [98, 15],
    [91, 22], [85, 19], [80, 13], [77, 8], [73, 19], [68, 24], [59, 25], [50, 29],
    [59, 22], [53, 16], [44, 13], [39, 21], [35, 29], [36, 36], [26, 39], [28, 41],
    [23, 38], [19, 40], [14, 45], [18, 40], [14, 38], [10, 44], [5, 43], [0, 39],
    [-5, 36], [-9, 37],
  ],
  // Africa
  [
    [-17, 15], [-16, 21], [-10, 31], [-5, 36], [10, 37], [16, 31], [25, 32], [32, 31],
    [35, 26], [43, 12], [51, 12], [47, 3], [40, -5], [40, -15], [35, -24], [28, -33],
    [18, -34], [15, -25], [12, -12], [10, -1], [8, 4], [-1, 5], [-9, 5], [-15, 11],
    [-17, 15],
  ],
  // North America
  [
    [-168, 66], [-160, 71], [-140, 70], [-125, 70], [-110, 69], [-94, 68], [-82, 62], [-78, 52],
    [-64, 59], [-55, 52], [-60, 46], [-70, 42], [-76, 35], [-81, 25], [-83, 29], [-90, 29],
    [-97, 26], [-95, 18], [-88, 21], [-83, 15], [-80, 9], [-83, 8], [-90, 14], [-104, 19],
    [-110, 24], [-117, 33], [-124, 41], [-124, 49], [-136, 58], [-150, 60], [-164, 55], [-166, 61],
    [-168, 66],
  ],
  // South America
  [
    [-78, 9], [-72, 12], [-61, 10], [-50, 0], [-38, -4], [-35, -8], [-39, -15], [-42, -23],
    [-53, -33], [-64, -42], [-68, -55], [-74, -52], [-72, -36], [-71, -18], [-81, -5], [-78, 3],
    [-78, 9],
  ],
  // Australia
  [
    [114, -22], [122, -17], [131, -12], [137, -15], [142, -11], [146, -18], [153, -27], [151, -34],
    [146, -38], [139, -36], [131, -32], [116, -34], [113, -26], [114, -22],
  ],
  // Greenland
  [
    [-52, 60], [-42, 64], [-22, 71], [-19, 80], [-40, 83], [-65, 79], [-55, 70], [-52, 60],
  ],
  // Japan
  [
    [130, 31], [132, 34], [136, 35], [140, 36], [142, 41], [145, 44], [141, 45], [139, 39],
    [134, 35], [129, 33], [130, 31],
  ],
  // UK
  [
    [-5, 50], [1, 51], [1, 53], [-2, 58], [-6, 57], [-4, 53], [-5, 50],
  ],
  // Ireland
  [
    [-10, 52], [-6, 52], [-6, 55], [-9, 55], [-10, 52],
  ],
  // Taiwan
  [
    [120.2, 22.0], [121.5, 22.6], [122.0, 25.1], [121.2, 25.1], [120.2, 23.6], [120.2, 22.0],
  ],
  // Sumatra
  [
    [95.4, 5.5], [99.0, 3.6], [103.5, -1.0], [105.8, -5.8], [104.0, -5.5], [99.2, -1.0], [95.4, 5.5],
  ],
  // Java
  [
    [105.8, -6.2], [111.0, -6.8], [114.5, -8.2], [112.0, -8.4], [106.0, -7.2], [105.8, -6.2],
  ],
  // Borneo
  [
    [109.0, 1.5], [114.5, 4.5], [118.2, 6.8], [118.5, 1.0], [116.0, -3.5], [111.0, -3.0], [109.0, 1.5],
  ],
  // Philippines (Luzon/Mindanao simplified)
  [
    [120.0, 14.5], [121.0, 18.4], [122.6, 17.5], [124.2, 12.6], [122.8, 12.8], [120.0, 14.5],
  ],
  // New Zealand
  [
    [167, -46], [171, -43], [175, -40], [173, -35], [178, -37], [174, -42], [169, -46], [167, -46],
  ],
  // Madagascar
  [
    [44, -25], [47, -25], [50, -13], [48, -12], [44, -19], [44, -25],
  ],
  // Sri Lanka
  [
    [79.8, 6.0], [81.8, 7.2], [80.4, 9.7], [79.8, 7.5], [79.8, 6.0],
  ],
];

const CITY_MATCH_RADIUS_KM = 60;

function approxKmDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const cosLat = Math.max(0.1, Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180)));
  const dy = (lat1 - lat2) * 111.32;
  const dx = (lon1 - lon2) * 111.32 * cosLat;
  return Math.hypot(dx, dy);
}

/**
 * Resolves a `(lat, lon)` coordinate offline to its nearest major city + country,
 * falling back to country bounding boxes when outside metro areas.
 */
export function resolveLocationForLatLon(lat: number, lon: number): ResolvedGeoLocation {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return {
      cityZh: '未知地点',
      cityEn: 'Unknown',
      countryZh: '全球',
      countryEn: 'Global',
      countryCode: 'XX',
      matchedCity: false,
    };
  }

  let bestCity: WorldCityEntry | null = null;
  let bestDistKm = Infinity;
  for (const city of WORLD_CITIES) {
    const d = approxKmDistance(lat, lon, city.lat, city.lon);
    if (d < bestDistKm) {
      bestDistKm = d;
      bestCity = city;
    }
  }

  if (bestCity && bestDistKm <= CITY_MATCH_RADIUS_KM) {
    return {
      cityZh: bestCity.cityZh,
      cityEn: bestCity.cityEn,
      countryZh: bestCity.countryZh,
      countryEn: bestCity.countryEn,
      countryCode: bestCity.countryCode,
      matchedCity: true,
    };
  }

  for (const bbox of SORTED_COUNTRY_BBOXES) {
    if (
      lat >= bbox.minLat &&
      lat <= bbox.maxLat &&
      lon >= bbox.minLon &&
      lon <= bbox.maxLon
    ) {
      return {
        cityZh: bbox.countryZh,
        cityEn: bbox.countryEn,
        countryZh: bbox.countryZh,
        countryEn: bbox.countryEn,
        countryCode: bbox.countryCode,
        matchedCity: false,
      };
    }
  }

  return {
    cityZh: '未知地点',
    cityEn: 'Unknown',
    countryZh: '全球',
    countryEn: 'Global',
    countryCode: 'XX',
    matchedCity: false,
  };
}
