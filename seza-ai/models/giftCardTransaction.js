("use strict");
const moment = require("moment");
const { Op } = require("sequelize");

module.exports = (sequelize, DataTypes) => {
  const GiftCardTransaction = sequelize.define(
    "giftCardTransactions",
    {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: DataTypes.INTEGER,
      },
      transactionId: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      productId: {
        allowNull: false,
        type: DataTypes.STRING,
      },
      countryCode: {
        allowNull: false,
        type: DataTypes.STRING(2),
      },
      quantity: {
        allowNull: false,
        type: DataTypes.INTEGER,
        defaultValue:1
      },
      unitPrice: {
        allowNull: false,
        type: DataTypes.DECIMAL(10, 2),
      },
      totalPrice: {
        allowNull: false,
        type: DataTypes.DECIMAL(10, 2),
      },
      senderName: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      receiverEmail: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      receiverCountryIso: {
        allowNull: true,
        type: DataTypes.STRING(2),
      },
      receiverPhone: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      receiverName: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      stripeIntentId: {
        allowNull: false,
        type: DataTypes.STRING,
      },
      brandId: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      brandName: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      logoUrl: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      categoryId: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      categoryName : {
          allowNull: true,
          type: DataTypes.STRING,
      },
      fkUserId: {
        allowNull: false,
        type: DataTypes.INTEGER,
      },
      status: {
        allowNull: false,
        type: DataTypes.ENUM("pending", "completed", "declined"),
        defaultValue: "completed",
      },
      discountAmount: {
        allowNull: false,
        type: DataTypes.DECIMAL(10, 2),
        defaultValue: 0,
      },
      refundDate: {
        allowNull: true,
        type: DataTypes.INTEGER,
      },
      errorMessage: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      errorCode: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      senderCurrency: {
        allowNull: true,
        type: DataTypes.STRING(3),
      },
      archive: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      createdAt: {
        allowNull: false,
        type: DataTypes.INTEGER,
      },
      updatedAt: {
        allowNull: false,
        type: DataTypes.INTEGER,
      },
    },
    {}
  );
  GiftCardTransaction.beforeCreate((giftCardTransaction) => {
    giftCardTransaction.dataValues.createdAt = moment().utc().unix();
    giftCardTransaction.dataValues.updatedAt = moment().utc().unix();
  });
  GiftCardTransaction.beforeUpdate((giftCardTransaction) => {
    giftCardTransaction.dataValues.updatedAt = moment().utc().unix();
  });
  GiftCardTransaction.createOne = async (GiftCardTransactionData) => {
    return  GiftCardTransaction.create(GiftCardTransactionData);
  };
  GiftCardTransaction.get = async (id, attributes) => {
    return await GiftCardTransaction.findOne({
      attributes: attributes,
      where: {
        id,
        archive: false,
      },
    });
  };
  GiftCardTransaction.getAll = async (userId) => {
    return  GiftCardTransaction.findAll({
      attributes:{exclude:[ "stripeIntentId"]},
      where: {
        fkUserId:userId,
        archive: false,
      },
      order: [["createdAt", "DESC"]],
    });
  };
  GiftCardTransaction.getByCondition = async (whereCondition, attributes) => {
    return await GiftCardTransaction.findOne({
      attributes: attributes,
      where: whereCondition
    });
  };
  return GiftCardTransaction;
};
