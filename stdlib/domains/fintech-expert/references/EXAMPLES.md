# FinTech Expert — Code Examples

Reference material for the `fintech-expert` skill. See [SKILL.md](../SKILL.md).

## Code Examples

### Payment Processing System

```python
import os
from enum import Enum
from dataclasses import dataclass, field
from typing import List, Optional, Dict
from datetime import datetime
from decimal import Decimal
import uuid
import hashlib

class PaymentStatus(Enum):
    PENDING = "pending"
    AUTHORIZED = "authorized"
    CAPTURED = "captured"
    SETTLED = "settled"
    FAILED = "failed"
    REFUNDED = "refunded"
    DISPUTED = "disputed"

class PaymentMethod(Enum):
    CARD = "card"
    ACH = "ach"
    WIRE = "wire"
    WALLET = "digital_wallet"
    CRYPTO = "cryptocurrency"

class Currency(Enum):
    USD = "USD"
    EUR = "EUR"
    GBP = "GBP"
    BTC = "BTC"
    ETH = "ETH"

@dataclass
class CardDetails:
    """Payment card information (PCI DSS compliant handling)"""
    card_number_last4: str
    card_brand: str  # Visa, Mastercard, Amex
    exp_month: int
    exp_year: int
    cardholder_name: str
    card_token: str  # Tokenized card data
    fingerprint: str  # Unique card identifier

    def is_expired(self) -> bool:
        """Check if card is expired"""
        now = datetime.now()
        return (self.exp_year < now.year or
                (self.exp_year == now.year and self.exp_month < now.month))

@dataclass
class BankAccount:
    """Bank account details"""
    account_number_last4: str
    routing_number: str
    account_type: str  # checking, savings
    bank_name: str
    account_holder_name: str

@dataclass
class Payment:
    """Payment transaction"""
    payment_id: str
    merchant_id: str
    customer_id: str
    amount: Decimal
    currency: Currency
    payment_method: PaymentMethod
    status: PaymentStatus
    created_at: datetime
    description: str

    # Optional payment method details
    card_details: Optional[CardDetails] = None
    bank_account: Optional[BankAccount] = None

    # Transaction tracking
    authorization_code: Optional[str] = None
    network_transaction_id: Optional[str] = None
    settled_at: Optional[datetime] = None

    # Risk and compliance
    risk_score: float = 0.0
    three_d_secure_verified: bool = False
    ip_address: Optional[str] = None
    billing_address: Dict = field(default_factory=dict)

    # Fees and net amount
    processing_fee: Decimal = Decimal('0')
    net_amount: Decimal = Decimal('0')

    metadata: Dict = field(default_factory=dict)

class PaymentProcessor:
    """Payment processing engine"""

    def __init__(self, merchant_id: str, api_key: str):
        self.merchant_id = merchant_id
        self.api_key = api_key
        self.payments: Dict[str, Payment] = {}

    def create_payment(self, amount: Decimal, currency: Currency,
                      payment_method: PaymentMethod, customer_id: str,
                      description: str = "", **kwargs) -> Payment:
        """Create a new payment transaction"""

        payment_id = f"pay_{uuid.uuid4().hex}"

        payment = Payment(
            payment_id=payment_id,
            merchant_id=self.merchant_id,
            customer_id=customer_id,
            amount=amount,
            currency=currency,
            payment_method=payment_method,
            status=PaymentStatus.PENDING,
            created_at=datetime.now(),
            description=description,
            **kwargs
        )

        self.payments[payment_id] = payment
        return payment

    def authorize_payment(self, payment: Payment) -> Dict:
        """Authorize payment (reserve funds)"""

        # Risk assessment
        risk_assessment = self._assess_risk(payment)
        payment.risk_score = risk_assessment['score']

        if risk_assessment['action'] == 'decline':
            payment.status = PaymentStatus.FAILED
            return {
                'success': False,
                'payment_id': payment.payment_id,
                'error': 'declined_by_risk',
                'message': 'Payment declined due to risk assessment'
            }

        # Card-specific checks
        if payment.payment_method == PaymentMethod.CARD:
            if payment.card_details.is_expired():
                payment.status = PaymentStatus.FAILED
                return {
                    'success': False,
                    'payment_id': payment.payment_id,
                    'error': 'card_expired',
                    'message': 'Card has expired'
                }

            # 3D Secure check for high-value transactions
            if payment.amount > Decimal('100') and not payment.three_d_secure_verified:
                return {
                    'success': False,
                    'payment_id': payment.payment_id,
                    'error': 'authentication_required',
                    'message': '3D Secure authentication required',
                    'requires_action': True,
                    'action_type': '3d_secure'
                }

        # Simulate authorization with payment network
        auth_result = self._call_payment_network(payment, 'authorize')

        if auth_result['approved']:
            payment.status = PaymentStatus.AUTHORIZED
            payment.authorization_code = auth_result['auth_code']
            payment.network_transaction_id = auth_result['transaction_id']

            return {
                'success': True,
                'payment_id': payment.payment_id,
                'status': payment.status.value,
                'authorization_code': payment.authorization_code
            }
        else:
            payment.status = PaymentStatus.FAILED
            return {
                'success': False,
                'payment_id': payment.payment_id,
                'error': auth_result['decline_code'],
                'message': auth_result['decline_message']
            }

    def capture_payment(self, payment_id: str, amount: Optional[Decimal] = None) -> Dict:
        """Capture authorized payment (actually charge the card)"""

        payment = self.payments.get(payment_id)
        if not payment:
            return {'success': False, 'error': 'payment_not_found'}

        if payment.status != PaymentStatus.AUTHORIZED:
            return {'success': False, 'error': 'payment_not_authorized'}

        capture_amount = amount or payment.amount

        # Calculate fees
        processing_fee = self._calculate_processing_fee(capture_amount, payment.payment_method)
        payment.processing_fee = processing_fee
        payment.net_amount = capture_amount - processing_fee

        # Capture with payment network
        capture_result = self._call_payment_network(payment, 'capture', capture_amount)

        if capture_result['success']:
            payment.status = PaymentStatus.CAPTURED
            payment.amount = capture_amount

            return {
                'success': True,
                'payment_id': payment.payment_id,
                'amount': float(capture_amount),
                'fee': float(processing_fee),
                'net': float(payment.net_amount),
                'status': payment.status.value
            }
        else:
            return {
                'success': False,
                'payment_id': payment.payment_id,
                'error': 'capture_failed'
            }

    def refund_payment(self, payment_id: str, amount: Optional[Decimal] = None,
                      reason: str = "") -> Dict:
        """Refund a captured payment"""

        payment = self.payments.get(payment_id)
        if not payment or payment.status not in [PaymentStatus.CAPTURED, PaymentStatus.SETTLED]:
            return {'success': False, 'error': 'invalid_payment_status'}

        refund_amount = amount or payment.amount

        refund_id = f"ref_{uuid.uuid4().hex}"

        # Process refund
        refund_result = self._call_payment_network(payment, 'refund', refund_amount)

        if refund_result['success']:
            if refund_amount == payment.amount:
                payment.status = PaymentStatus.REFUNDED

            return {
                'success': True,
                'refund_id': refund_id,
                'payment_id': payment.payment_id,
                'amount': float(refund_amount),
                'reason': reason
            }
        else:
            return {'success': False, 'error': 'refund_failed'}

    def _assess_risk(self, payment: Payment) -> Dict:
        """Fraud and risk assessment"""
        risk_score = 0.0

        # High-value transaction
        if payment.amount > Decimal('1000'):
            risk_score += 20

        # New customer
        if payment.metadata.get('customer_age_days', 999) < 30:
            risk_score += 15

        # International transaction
        if payment.metadata.get('is_international'):
            risk_score += 10

        # Velocity check (multiple transactions in short time)
        if payment.metadata.get('transactions_last_hour', 0) > 3:
            risk_score += 25

        # IP address mismatch with billing address
        if payment.metadata.get('ip_country') != payment.billing_address.get('country'):
            risk_score += 20

        # Determine action
        if risk_score >= 70:
            action = 'decline'
        elif risk_score >= 50:
            action = 'review'
        else:
            action = 'approve'

        return {
            'score': risk_score,
            'action': action,
            'factors': ['high_value', 'new_customer'] if risk_score > 50 else []
        }

    def _calculate_processing_fee(self, amount: Decimal,
                                  payment_method: PaymentMethod) -> Decimal:
        """Calculate processing fees"""
        if payment_method == PaymentMethod.CARD:
            # 2.9% + $0.30 (typical Stripe pricing)
            return amount * Decimal('0.029') + Decimal('0.30')
        elif payment_method == PaymentMethod.ACH:
            # $0.80 flat fee
            return Decimal('0.80')
        else:
            return Decimal('0')

    def _call_payment_network(self, payment: Payment, operation: str,
                             amount: Optional[Decimal] = None) -> Dict:
        """Simulate call to payment network (Visa/Mastercard/etc.)"""
        # In real implementation, this would make API calls to payment processor
        # (Stripe, Adyen, Braintree, etc.) or directly to card networks

        if operation == 'authorize':
            return {
                'approved': True,
                'auth_code': f"AUTH{uuid.uuid4().hex[:8].upper()}",
                'transaction_id': f"TXN{uuid.uuid4().hex}"
            }
        elif operation == 'capture':
            return {'success': True}
        elif operation == 'refund':
            return {'success': True}

        return {'success': False}

class OpenBankingAPI:
    """Open Banking API implementation (PSD2 compliant)"""

    def __init__(self, bank_id: str):
        self.bank_id = bank_id
        self.consents: Dict[str, Dict] = {}

    def create_consent(self, customer_id: str, tpp_id: str,
                      permissions: List[str], valid_until: datetime) -> Dict:
        """Create consent for third-party provider (TPP) access"""

        consent_id = f"consent_{uuid.uuid4().hex}"

        consent = {
            'consent_id': consent_id,
            'customer_id': customer_id,
            'tpp_id': tpp_id,
            'permissions': permissions,  # e.g., ['ReadAccountsDetail', 'ReadTransactionsDetail']
            'status': 'awaiting_authorization',
            'created_at': datetime.now(),
            'valid_until': valid_until,
            'authorization_url': f"https://bank.example.com/auth/{consent_id}"
        }

        self.consents[consent_id] = consent
        return consent

    def authorize_consent(self, consent_id: str,
                         authentication_method: str) -> Dict:
        """Customer authorizes consent (SCA required)"""

        consent = self.consents.get(consent_id)
        if not consent:
            return {'success': False, 'error': 'consent_not_found'}

        # Verify Strong Customer Authentication (SCA)
        # Requires at least 2 of: knowledge, possession, inherence
        if authentication_method not in ['biometric_and_password', 'sms_and_password']:
            return {'success': False, 'error': 'sca_required'}

        consent['status'] = 'authorized'
        consent['authorized_at'] = datetime.now()
        consent['access_token'] = f"token_{uuid.uuid4().hex}"

        return {
            'success': True,
            'consent_id': consent_id,
            'access_token': consent['access_token']
        }

    def get_accounts(self, access_token: str) -> Dict:
        """Account Information Service (AIS) - Get accounts"""

        consent = self._verify_token(access_token, 'ReadAccountsDetail')
        if not consent:
            return {'error': 'invalid_token'}

        # Return account data
        return {
            'accounts': [
                {
                    'account_id': 'ACC123456',
                    'account_type': 'checking',
                    'currency': 'USD',
                    'balance': {
                        'available': 5420.50,
                        'current': 5420.50
                    },
                    'account_number': '****6789',
                    'routing_number': '021000021'
                }
            ]
        }

    def get_transactions(self, access_token: str, account_id: str,
                        from_date: datetime, to_date: datetime) -> Dict:
        """Get account transactions"""

        consent = self._verify_token(access_token, 'ReadTransactionsDetail')
        if not consent:
            return {'error': 'invalid_token'}

        # Return transaction data
        return {
            'transactions': [
                {
                    'transaction_id': 'TXN001',
                    'date': '2025-01-18',
                    'description': 'AMAZON.COM',
                    'amount': -45.99,
                    'currency': 'USD',
                    'category': 'shopping'
                }
            ]
        }

    def initiate_payment(self, access_token: str, payment_data: Dict) -> Dict:
        """Payment Initiation Service (PIS)"""

        consent = self._verify_token(access_token, 'InitiatePayment')
        if not consent:
            return {'error': 'invalid_token'}

        # Initiate payment
        payment_id = f"pmt_{uuid.uuid4().hex}"

        return {
            'payment_id': payment_id,
            'status': 'pending',
            'authorization_url': f"https://bank.example.com/authorize-payment/{payment_id}"
        }

    def _verify_token(self, access_token: str, required_permission: str) -> Optional[Dict]:
        """Verify access token and permissions"""
        for consent in self.consents.values():
            if (consent.get('access_token') == access_token and
                consent['status'] == 'authorized' and
                required_permission in consent['permissions'] and
                consent['valid_until'] > datetime.now()):
                return consent
        return None

# Example usage
def example_payment_workflow():
    """Example payment processing workflow"""

    # Credentials come from the environment, never from source.
    processor = PaymentProcessor(
        merchant_id=os.environ["MERCHANT_ID"],
        api_key=os.environ["PAYMENT_API_KEY"],
    )

    # Create payment
    card = CardDetails(
        card_number_last4="4242",
        card_brand="Visa",
        exp_month=12,
        exp_year=2027,
        cardholder_name="John Doe",
        card_token="tok_visa_4242",
        fingerprint="fp_123abc"
    )

    payment = processor.create_payment(
        amount=Decimal('99.99'),
        currency=Currency.USD,
        payment_method=PaymentMethod.CARD,
        customer_id="cust_456",
        description="Premium subscription",
        card_details=card,
        three_d_secure_verified=True,
        ip_address="192.168.1.1",
        billing_address={'country': 'US', 'zip': '94107'}
    )

    print(f"Payment created: {payment.payment_id}")

    # Authorize
    auth_result = processor.authorize_payment(payment)
    print(f"Authorization: {auth_result}")

    if auth_result['success']:
        # Capture
        capture_result = processor.capture_payment(payment.payment_id)
        print(f"Capture: {capture_result}")

def example_open_banking():
    """Example Open Banking workflow"""

    api = OpenBankingAPI(bank_id="bank_xyz")

    # TPP requests consent
    consent = api.create_consent(
        customer_id="customer_789",
        tpp_id="tpp_fintech_app",
        permissions=['ReadAccountsDetail', 'ReadTransactionsDetail'],
        valid_until=datetime(2025, 12, 31)
    )

    print(f"Consent created: {consent['consent_id']}")
    print(f"Authorization URL: {consent['authorization_url']}")

    # Customer authorizes (with SCA)
    auth_result = api.authorize_consent(
        consent['consent_id'],
        authentication_method='biometric_and_password'
    )

    if auth_result['success']:
        access_token = auth_result['access_token']

        # TPP accesses account data
        accounts = api.get_accounts(access_token)
        print(f"Accounts: {accounts}")

if __name__ == "__main__":
    example_payment_workflow()
    print("\n" + "="*50 + "\n")
    example_open_banking()
```

### Idempotent Money Movement in Minor Units

Demonstrates a transfer keyed by an idempotency key, with amounts held as integer
minor units under their ISO 4217 exponent so that no rounding can be introduced
and a retried request can never move money twice.

```python
from dataclasses import dataclass
from decimal import Decimal
from typing import Dict

# ISO 4217 minor-unit exponent. JPY has none and TND has three: code that
# assumes "cents" everywhere divides JPY by 100 and TND by 10.
MINOR_UNITS = {"USD": 2, "EUR": 2, "GBP": 2, "JPY": 0, "TND": 3}


@dataclass(frozen=True)
class Money:
    minor: int
    currency: str

    @classmethod
    def parse(cls, amount: str, currency: str) -> "Money":
        # Parse through Decimal, never float: 19.99 has no binary
        # representation, so a float path loses or invents fractions of a cent.
        exponent = MINOR_UNITS[currency]
        scaled = Decimal(amount).scaleb(exponent)
        if scaled != scaled.to_integral_value():
            raise ValueError(f"{amount} {currency} is finer than the currency's minor unit")
        return cls(int(scaled), currency)

    def __str__(self) -> str:
        return f"{Decimal(self.minor).scaleb(-MINOR_UNITS[self.currency])} {self.currency}"


class Ledger:
    def __init__(self) -> None:
        self._balances: Dict[str, int] = {}
        self._applied: Dict[str, dict] = {}

    def credit(self, account: str, money: Money) -> None:
        self._balances[account] = self._balances.get(account, 0) + money.minor

    def transfer(self, idempotency_key: str, debit: str, credit: str, money: Money) -> dict:
        # The key is the unit of truth, not the request body. A retried POST
        # must return the first outcome unchanged; the same key carrying
        # different parameters is a client defect and is refused rather than
        # silently answered with the old result.
        prior = self._applied.get(idempotency_key)
        request = (debit, credit, money)
        if prior is not None:
            if prior["request"] != request:
                raise ValueError(
                    f"idempotency key {idempotency_key} replayed with different parameters"
                )
            return prior["result"]

        if money.minor <= 0:
            raise ValueError("transfer amount must be positive")
        if self._balances.get(debit, 0) < money.minor:
            # Fail closed: nothing is debited, nothing is credited, and no
            # record is written under the key, so a later retry can succeed
            # once the account is funded.
            raise ValueError("insufficient funds")

        self._balances[debit] -= money.minor
        self._balances[credit] = self._balances.get(credit, 0) + money.minor
        result = {
            "status": "settled",
            "amount": str(money),
            "debit_balance_minor": self._balances[debit],
            "credit_balance_minor": self._balances[credit],
        }
        self._applied[idempotency_key] = {"request": request, "result": result}
        return result


if __name__ == "__main__":
    ledger = Ledger()
    ledger.credit("acct-payer", Money.parse("250.00", "USD"))

    first = ledger.transfer("idem-7f3c", "acct-payer", "acct-payee", Money.parse("19.99", "USD"))
    retry = ledger.transfer("idem-7f3c", "acct-payer", "acct-payee", Money.parse("19.99", "USD"))
    print(first)
    print("retry returned the same settlement:", first == retry)

    for bad in (("19.999", "USD"), ("100.5", "JPY")):
        try:
            Money.parse(*bad)
        except ValueError as exc:
            print("rejected:", exc)
```
