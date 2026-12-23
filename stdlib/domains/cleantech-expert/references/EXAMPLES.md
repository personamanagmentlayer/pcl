# CleanTech Expert — Code Examples

Reference material for the `cleantech-expert` skill. See [SKILL.md](../SKILL.md).

## Code Examples

### Carbon Tracking and Accounting System

```python
from enum import Enum
from dataclasses import dataclass, field
from typing import List, Dict, Optional
from datetime import datetime, date
from decimal import Decimal
import uuid

class EmissionScope(Enum):
    SCOPE_1 = "Scope 1: Direct Emissions"
    SCOPE_2 = "Scope 2: Indirect Emissions (Electricity)"
    SCOPE_3 = "Scope 3: Other Indirect Emissions"

class EmissionCategory(Enum):
    # Scope 1
    STATIONARY_COMBUSTION = "Stationary Combustion"
    MOBILE_COMBUSTION = "Mobile Combustion"
    FUGITIVE_EMISSIONS = "Fugitive Emissions"
    PROCESS_EMISSIONS = "Process Emissions"

    # Scope 2
    PURCHASED_ELECTRICITY = "Purchased Electricity"
    PURCHASED_HEAT = "Purchased Heat/Steam"

    # Scope 3
    PURCHASED_GOODS = "Purchased Goods and Services"
    CAPITAL_GOODS = "Capital Goods"
    UPSTREAM_TRANSPORT = "Upstream Transportation"
    WASTE = "Waste Generated in Operations"
    BUSINESS_TRAVEL = "Business Travel"
    EMPLOYEE_COMMUTING = "Employee Commuting"
    DOWNSTREAM_TRANSPORT = "Downstream Transportation"
    USE_OF_SOLD_PRODUCTS = "Use of Sold Products"
    END_OF_LIFE = "End-of-life Treatment"

class EmissionUnit(Enum):
    KG_CO2E = "kg CO2e"
    TONNES_CO2E = "tonnes CO2e"
    MT_CO2E = "metric tons CO2e"

@dataclass
class EmissionFactor:
    """Emission factor for converting activity to emissions"""
    factor_id: str
    category: EmissionCategory
    scope: EmissionScope
    activity_type: str  # e.g., "natural_gas", "electricity_grid", "gasoline"
    region: str  # Geographic region
    factor_value: Decimal  # kg CO2e per unit
    activity_unit: str  # e.g., "kWh", "gallon", "kg"
    source: str  # Data source (EPA, DEFRA, etc.)
    year: int  # Year of emission factor
    ghg_breakdown: Dict[str, Decimal] = field(default_factory=dict)  # CO2, CH4, N2O

@dataclass
class EmissionActivity:
    """Activity data that generates emissions"""
    activity_id: str
    organization_id: str
    facility_id: Optional[str]
    category: EmissionCategory
    scope: EmissionScope
    activity_type: str
    activity_amount: Decimal
    activity_unit: str
    activity_date: date
    description: str = ""

    # Calculated emissions
    emission_factor_id: Optional[str] = None
    emissions_kg_co2e: Decimal = Decimal('0')
    emissions_calculated: bool = False

    # Supporting data
    invoice_number: Optional[str] = None
    vendor: Optional[str] = None
    metadata: Dict = field(default_factory=dict)

@dataclass
class CarbonOffset:
    """Carbon offset/credit"""
    offset_id: str
    project_name: str
    project_type: str  # reforestation, renewable_energy, carbon_capture, etc.
    registry: str  # VCS, Gold Standard, etc.
    serial_number: str
    vintage_year: int
    quantity_tonnes_co2e: Decimal
    retirement_date: Optional[date] = None
    retired_for: Optional[str] = None  # Organization or purpose

class CarbonAccountingSystem:
    """Comprehensive carbon accounting and tracking system"""

    def __init__(self):
        self.emission_factors: Dict[str, EmissionFactor] = {}
        self.activities: List[EmissionActivity] = []
        self.offsets: List[CarbonOffset] = []
        self._load_emission_factors()

    def _load_emission_factors(self):
        """Load emission factors database"""

        # Example emission factors (EPA 2024)

        # Scope 1 - Natural Gas
        self.emission_factors['natural_gas_us'] = EmissionFactor(
            factor_id='natural_gas_us',
            category=EmissionCategory.STATIONARY_COMBUSTION,
            scope=EmissionScope.SCOPE_1,
            activity_type='natural_gas',
            region='US',
            factor_value=Decimal('53.06'),  # kg CO2e per MMBtu
            activity_unit='MMBtu',
            source='EPA',
            year=2024,
            ghg_breakdown={'CO2': Decimal('53.02'), 'CH4': Decimal('0.001'), 'N2O': Decimal('0.0001')}
        )

        # Scope 1 - Gasoline (Mobile)
        self.emission_factors['gasoline_us'] = EmissionFactor(
            factor_id='gasoline_us',
            category=EmissionCategory.MOBILE_COMBUSTION,
            scope=EmissionScope.SCOPE_1,
            activity_type='gasoline',
            region='US',
            factor_value=Decimal('8.78'),  # kg CO2e per gallon
            activity_unit='gallon',
            source='EPA',
            year=2024
        )

        # Scope 1 - Diesel
        self.emission_factors['diesel_us'] = EmissionFactor(
            factor_id='diesel_us',
            category=EmissionCategory.MOBILE_COMBUSTION,
            scope=EmissionScope.SCOPE_1,
            activity_type='diesel',
            region='US',
            factor_value=Decimal('10.21'),  # kg CO2e per gallon
            activity_unit='gallon',
            source='EPA',
            year=2024
        )

        # Scope 2 - Electricity (US Grid Average)
        self.emission_factors['electricity_us_grid'] = EmissionFactor(
            factor_id='electricity_us_grid',
            category=EmissionCategory.PURCHASED_ELECTRICITY,
            scope=EmissionScope.SCOPE_2,
            activity_type='electricity_grid',
            region='US',
            factor_value=Decimal('0.385'),  # kg CO2e per kWh (2024 US avg)
            activity_unit='kWh',
            source='EPA eGRID',
            year=2024
        )

        # Scope 3 - Business Travel (Air)
        self.emission_factors['air_travel_short_haul'] = EmissionFactor(
            factor_id='air_travel_short_haul',
            category=EmissionCategory.BUSINESS_TRAVEL,
            scope=EmissionScope.SCOPE_3,
            activity_type='air_travel_short_haul',
            region='Global',
            factor_value=Decimal('0.255'),  # kg CO2e per passenger-km
            activity_unit='passenger-km',
            source='DEFRA',
            year=2024
        )

        # Scope 3 - Employee Commuting (Car)
        self.emission_factors['commute_car'] = EmissionFactor(
            factor_id='commute_car',
            category=EmissionCategory.EMPLOYEE_COMMUTING,
            scope=EmissionScope.SCOPE_3,
            activity_type='car_commute',
            region='US',
            factor_value=Decimal('0.403'),  # kg CO2e per mile (average car)
            activity_unit='mile',
            source='EPA',
            year=2024
        )

    def record_activity(self, activity: EmissionActivity) -> Dict:
        """Record emission-generating activity"""

        # Find appropriate emission factor
        factor = self._find_emission_factor(
            activity.activity_type,
            activity.category,
            activity.scope
        )

        if factor:
            # Calculate emissions
            activity.emission_factor_id = factor.factor_id

            # Convert units if necessary
            activity_in_factor_units = self._convert_units(
                activity.activity_amount,
                activity.activity_unit,
                factor.activity_unit
            )

            emissions_kg = activity_in_factor_units * factor.factor_value
            activity.emissions_kg_co2e = emissions_kg
            activity.emissions_calculated = True

        self.activities.append(activity)

        return {
            'activity_id': activity.activity_id,
            'emissions_kg_co2e': float(activity.emissions_kg_co2e),
            'emissions_tonnes_co2e': float(activity.emissions_kg_co2e / 1000),
            'emission_factor_used': activity.emission_factor_id,
            'calculated': activity.emissions_calculated
        }

    def _find_emission_factor(self, activity_type: str,
                             category: EmissionCategory,
                             scope: EmissionScope) -> Optional[EmissionFactor]:
        """Find appropriate emission factor"""

        for factor in self.emission_factors.values():
            if (factor.activity_type == activity_type and
                factor.category == category and
                factor.scope == scope):
                return factor

        return None

    def _convert_units(self, amount: Decimal, from_unit: str,
                      to_unit: str) -> Decimal:
        """Convert between units (simplified)"""

        # In production, use comprehensive unit conversion library
        if from_unit == to_unit:
            return amount

        # Example conversions
        conversions = {
            ('therms', 'MMBtu'): Decimal('0.1'),
            ('kWh', 'MWh'): Decimal('0.001'),
            ('km', 'mile'): Decimal('0.621371'),
            ('mile', 'km'): Decimal('1.60934')
        }

        key = (from_unit, to_unit)
        if key in conversions:
            return amount * conversions[key]

        return amount

    def calculate_carbon_footprint(self, organization_id: str,
                                  start_date: date, end_date: date) -> Dict:
        """Calculate total carbon footprint for period"""

        # Filter activities
        period_activities = [
            a for a in self.activities
            if (a.organization_id == organization_id and
                start_date <= a.activity_date <= end_date and
                a.emissions_calculated)
        ]

        # Calculate by scope
        scope_totals = {
            EmissionScope.SCOPE_1: Decimal('0'),
            EmissionScope.SCOPE_2: Decimal('0'),
            EmissionScope.SCOPE_3: Decimal('0')
        }

        # Calculate by category
        category_totals = {}

        for activity in period_activities:
            scope_totals[activity.scope] += activity.emissions_kg_co2e

            if activity.category not in category_totals:
                category_totals[activity.category] = Decimal('0')
            category_totals[activity.category] += activity.emissions_kg_co2e

        # Convert to tonnes
        total_tonnes = sum(scope_totals.values()) / 1000

        # Calculate reductions from offsets
        period_offsets = [
            o for o in self.offsets
            if (o.retirement_date and
                start_date <= o.retirement_date <= end_date and
                o.retired_for == organization_id)
        ]
        offset_tonnes = sum(o.quantity_tonnes_co2e for o in period_offsets)

        net_tonnes = total_tonnes - offset_tonnes

        return {
            'organization_id': organization_id,
            'reporting_period': f"{start_date} to {end_date}",
            'gross_emissions_tonnes_co2e': float(total_tonnes),
            'scope_breakdown': {
                'scope_1': float(scope_totals[EmissionScope.SCOPE_1] / 1000),
                'scope_2': float(scope_totals[EmissionScope.SCOPE_2] / 1000),
                'scope_3': float(scope_totals[EmissionScope.SCOPE_3] / 1000)
            },
            'category_breakdown': {
                cat.value: float(total / 1000)
                for cat, total in category_totals.items()
            },
            'carbon_offsets_tonnes_co2e': float(offset_tonnes),
            'net_emissions_tonnes_co2e': float(net_tonnes),
            'total_activities': len(period_activities)
        }

    def retire_carbon_offset(self, offset: CarbonOffset,
                           organization_id: str) -> Dict:
        """Retire carbon offset for organization"""

        offset.retirement_date = date.today()
        offset.retired_for = organization_id

        self.offsets.append(offset)

        return {
            'offset_id': offset.offset_id,
            'project': offset.project_name,
            'quantity': float(offset.quantity_tonnes_co2e),
            'retirement_date': offset.retirement_date.isoformat(),
            'status': 'retired'
        }

class RenewableEnergySystem:
    """Renewable energy generation and monitoring"""

    @dataclass
    class EnergyGeneration:
        timestamp: datetime
        source_type: str  # solar, wind, hydro, etc.
        energy_kwh: Decimal
        capacity_factor: float  # Actual output / Maximum possible

    @dataclass
    class SolarInstallation:
        installation_id: str
        capacity_kw: Decimal
        panel_count: int
        location: Dict
        installation_date: date
        inverter_efficiency: float = 0.96

    def __init__(self):
        self.installations: List[RenewableEnergySystem.SolarInstallation] = []
        self.generation_data: List[RenewableEnergySystem.EnergyGeneration] = []

    def calculate_solar_generation(self, installation: SolarInstallation,
                                  irradiance_kwh_m2: Decimal,
                                  hours: Decimal) -> Decimal:
        """Calculate expected solar energy generation"""

        # Simplified calculation
        # Real systems use much more complex models (PVWatts, etc.)

        energy_kwh = (
            installation.capacity_kw *
            hours *
            irradiance_kwh_m2 *
            Decimal(str(installation.inverter_efficiency))
        )

        generation = self.EnergyGeneration(
            timestamp=datetime.now(),
            source_type='solar',
            energy_kwh=energy_kwh,
            capacity_factor=float(energy_kwh / (installation.capacity_kw * hours))
        )

        self.generation_data.append(generation)

        return energy_kwh

    def calculate_avoided_emissions(self, energy_kwh: Decimal,
                                   grid_emission_factor: Decimal) -> Decimal:
        """Calculate CO2 emissions avoided by renewable generation"""

        # Emissions avoided = Generation (kWh) × Grid emission factor (kg CO2e/kWh)
        avoided_kg_co2e = energy_kwh * grid_emission_factor

        return avoided_kg_co2e

class ESGReportingEngine:
    """ESG (Environmental, Social, Governance) reporting"""

    def __init__(self, carbon_system: CarbonAccountingSystem):
        self.carbon_system = carbon_system

    def generate_tcfd_report(self, organization_id: str, year: int) -> Dict:
        """Generate TCFD (Task Force on Climate-related Financial Disclosures) report"""

        # Calculate carbon footprint
        start_date = date(year, 1, 1)
        end_date = date(year, 12, 31)

        footprint = self.carbon_system.calculate_carbon_footprint(
            organization_id, start_date, end_date
        )

        report = {
            'framework': 'TCFD',
            'organization_id': organization_id,
            'reporting_year': year,

            # Governance
            'governance': {
                'board_oversight': 'Climate oversight by Sustainability Committee',
                'management_role': 'Chief Sustainability Officer leads climate strategy'
            },

            # Strategy
            'strategy': {
                'climate_risks': [
                    {
                        'type': 'transition_risk',
                        'category': 'policy_and_legal',
                        'description': 'Carbon pricing mechanisms',
                        'time_horizon': 'short_term'
                    },
                    {
                        'type': 'physical_risk',
                        'category': 'acute',
                        'description': 'Extreme weather events',
                        'time_horizon': 'medium_term'
                    }
                ],
                'climate_opportunities': [
                    {
                        'category': 'resource_efficiency',
                        'description': 'Energy efficiency improvements',
                        'financial_impact': 'cost_savings'
                    }
                ]
            },

            # Risk Management
            'risk_management': {
                'identification_process': 'Annual climate risk assessment',
                'assessment_process': 'Quantitative scenario analysis',
                'integration': 'Integrated into enterprise risk management'
            },

            # Metrics and Targets
            'metrics_and_targets': {
                'ghg_emissions': footprint,
                'emissions_intensity': {
                    'per_revenue': float(footprint['gross_emissions_tonnes_co2e'] / 10_000_000),  # per $M
                    'per_employee': float(footprint['gross_emissions_tonnes_co2e'] / 500)  # example
                },
                'targets': {
                    'net_zero_year': 2050,
                    'interim_target': 'Reduce emissions 50% by 2030 (vs 2020 baseline)',
                    'renewable_energy_target': '100% by 2030'
                }
            }
        }

        return report

    def generate_gri_report(self, organization_id: str, year: int) -> Dict:
        """Generate GRI (Global Reporting Initiative) sustainability report"""

        # GRI standards cover environmental, social, and governance topics

        start_date = date(year, 1, 1)
        end_date = date(year, 12, 31)

        footprint = self.carbon_system.calculate_carbon_footprint(
            organization_id, start_date, end_date
        )

        return {
            'framework': 'GRI Standards',
            'organization_id': organization_id,
            'reporting_year': year,

            # GRI 305: Emissions
            'gri_305_emissions': {
                '305-1': {  # Direct (Scope 1) GHG emissions
                    'gross_scope_1_emissions': footprint['scope_breakdown']['scope_1'],
                    'gases_included': ['CO2', 'CH4', 'N2O'],
                    'biogenic_co2': 0
                },
                '305-2': {  # Indirect (Scope 2) GHG emissions
                    'location_based': footprint['scope_breakdown']['scope_2'],
                    'market_based': None  # If using renewable energy certificates
                },
                '305-3': {  # Other indirect (Scope 3) GHG emissions
                    'scope_3_emissions': footprint['scope_breakdown']['scope_3'],
                    'categories_included': ['Business travel', 'Employee commuting', 'Purchased goods']
                },
                '305-4': {  # GHG emissions intensity
                    'intensity_ratio': float(footprint['gross_emissions_tonnes_co2e'] / 10_000_000),
                    'denominator': 'revenue_usd'
                }
            },

            # GRI 302: Energy
            'gri_302_energy': {
                '302-1': {  # Energy consumption within organization
                    'total_energy_consumption': 50000,  # MWh (example)
                    'electricity': 40000,
                    'heating': 8000,
                    'cooling': 2000
                },
                '302-3': {  # Energy intensity
                    'energy_intensity_ratio': 5.0,  # MWh per $M revenue
                    'denominator': 'revenue_usd'
                }
            }
        }

# Example usage
def example_carbon_accounting():
    """Example carbon accounting workflow"""

    carbon_system = CarbonAccountingSystem()

    # Record Scope 1 emissions - Natural gas for heating
    activity1 = EmissionActivity(
        activity_id=str(uuid.uuid4()),
        organization_id='ORG-001',
        facility_id='FACILITY-HQ',
        category=EmissionCategory.STATIONARY_COMBUSTION,
        scope=EmissionScope.SCOPE_1,
        activity_type='natural_gas',
        activity_amount=Decimal('1000'),  # MMBtu
        activity_unit='MMBtu',
        activity_date=date(2025, 1, 15),
        description='January natural gas heating'
    )

    result1 = carbon_system.record_activity(activity1)
    print(f"Natural gas emissions: {result1['emissions_tonnes_co2e']:.2f} tonnes CO2e")

    # Record Scope 2 emissions - Electricity
    activity2 = EmissionActivity(
        activity_id=str(uuid.uuid4()),
        organization_id='ORG-001',
        facility_id='FACILITY-HQ',
        category=EmissionCategory.PURCHASED_ELECTRICITY,
        scope=EmissionScope.SCOPE_2,
        activity_type='electricity_grid',
        activity_amount=Decimal('50000'),  # kWh
        activity_unit='kWh',
        activity_date=date(2025, 1, 15),
        description='January electricity consumption'
    )

    result2 = carbon_system.record_activity(activity2)
    print(f"Electricity emissions: {result2['emissions_tonnes_co2e']:.2f} tonnes CO2e")

    # Record Scope 3 emissions - Business travel
    activity3 = EmissionActivity(
        activity_id=str(uuid.uuid4()),
        organization_id='ORG-001',
        facility_id=None,
        category=EmissionCategory.BUSINESS_TRAVEL,
        scope=EmissionScope.SCOPE_3,
        activity_type='air_travel_short_haul',
        activity_amount=Decimal('5000'),  # passenger-km
        activity_unit='passenger-km',
        activity_date=date(2025, 1, 20),
        description='Team travel to conference'
    )

    result3 = carbon_system.record_activity(activity3)
    print(f"Business travel emissions: {result3['emissions_tonnes_co2e']:.2f} tonnes CO2e")

    # Calculate total footprint
    footprint = carbon_system.calculate_carbon_footprint(
        'ORG-001',
        date(2025, 1, 1),
        date(2025, 1, 31)
    )

    print(f"\nTotal January emissions: {footprint['gross_emissions_tonnes_co2e']:.2f} tonnes CO2e")
    print(f"Scope 1: {footprint['scope_breakdown']['scope_1']:.2f} tonnes")
    print(f"Scope 2: {footprint['scope_breakdown']['scope_2']:.2f} tonnes")
    print(f"Scope 3: {footprint['scope_breakdown']['scope_3']:.2f} tonnes")

    # Retire carbon offset
    offset = CarbonOffset(
        offset_id='OFFSET-001',
        project_name='Amazon Rainforest Conservation',
        project_type='reforestation',
        registry='VCS',
        serial_number='VCS-123-456-789',
        vintage_year=2024,
        quantity_tonnes_co2e=Decimal('10.0')
    )

    carbon_system.retire_carbon_offset(offset, 'ORG-001')
    print(f"\nRetired {offset.quantity_tonnes_co2e} tonnes CO2e of offsets")

    # Generate ESG report
    esg = ESGReportingEngine(carbon_system)
    tcfd_report = esg.generate_tcfd_report('ORG-001', 2025)
    print(f"\nTCFD Report generated for {tcfd_report['reporting_year']}")

if __name__ == "__main__":
    example_carbon_accounting()
```

### Metered Energy to Scope 2 Emissions

Demonstrates aggregating 15-minute meter intervals into kWh and pricing them both
location-based and market-based under the GHG Protocol Scope 2 guidance, with
curtailed generation kept out of the renewable supply.

```python
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import List

INTERVAL = timedelta(minutes=15)

# Grid average emission factors, kgCO2e per kWh, keyed by region and vintage.
# Factors are revised every year: an emissions figure whose factor vintage is
# not recorded cannot be reproduced or audited later.
GRID_FACTOR_KGCO2E_PER_KWH = {"US-MIDA-2024": Decimal("0.3233")}


@dataclass(frozen=True)
class MeterInterval:
    start: datetime
    avg_site_demand_kw: Decimal   # average site demand over the interval
    onsite_pv_kw: Decimal         # behind-the-meter generation actually used
    curtailed_pv_kw: Decimal      # generation the inverter was told to drop


def interval_kwh(power_kw: Decimal) -> Decimal:
    # Energy is power times time, and a 15-minute interval is a quarter hour.
    # Summing kW readings as if they were kWh is the most common error in a
    # first metering integration - it inflates energy by 4x at this interval.
    return power_kw * Decimal(int(INTERVAL.total_seconds())) / Decimal("3600")


def scope2(
    intervals: List[MeterInterval],
    factor_key: str,
    certificates_kwh: Decimal,
) -> dict:
    factor = GRID_FACTOR_KGCO2E_PER_KWH[factor_key]
    imported = sum(
        (interval_kwh(i.avg_site_demand_kw - i.onsite_pv_kw) for i in intervals),
        Decimal("0"),
    )
    onsite_delivered = sum((interval_kwh(i.onsite_pv_kw) for i in intervals), Decimal("0"))
    curtailed = sum((interval_kwh(i.curtailed_pv_kw) for i in intervals), Decimal("0"))

    # Location-based: every imported kWh at the grid average factor.
    location_based = imported * factor

    # Market-based: contractual instruments retire against imported volume
    # only, and only up to what was imported. Curtailed energy was never
    # generated, so it can neither be claimed nor certificated.
    matched = min(imported, certificates_kwh)
    market_based = (imported - matched) * factor

    cents = Decimal("0.001")
    return {
        "factor_vintage": factor_key,
        "imported_kwh": imported.quantize(cents),
        "onsite_delivered_kwh": onsite_delivered.quantize(cents),
        "curtailed_kwh": curtailed.quantize(cents),
        "certificates_applied_kwh": matched.quantize(cents),
        "scope2_location_based_kgco2e": location_based.quantize(cents, ROUND_HALF_UP),
        "scope2_market_based_kgco2e": market_based.quantize(cents, ROUND_HALF_UP),
    }


if __name__ == "__main__":
    noon = datetime(2026, 6, 21, 12, 0)
    hour = [
        MeterInterval(noon + n * INTERVAL, Decimal("420"), Decimal("180"), Decimal("35"))
        for n in range(4)
    ]
    for key, value in scope2(hour, "US-MIDA-2024", Decimal("150")).items():
        print(f"{key}: {value}")
```
